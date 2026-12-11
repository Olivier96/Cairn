# Cairn

A local, offline, plugin-free Markdown notes app that works directly on an existing Obsidian vault.

- **Same files:** a vault is just a folder of `.md` files. Wikilinks, embeds, frontmatter, callouts, tags, `.canvas` files and task notes all work as-is.
- **Reads your Obsidian setup:** daily notes, templates, attachment folder, link style, theme/accent and graph color groups are imported from `.obsidian/`. Cairn **never writes** to `.obsidian/`; its own settings live in `.cairn/`, so you can switch back to Obsidian at any time.
- **Offline by design:** no plugins, no telemetry, no update checks, no AI. Network access is blocked at several layers and verified with Chromium's own network log. See [PRIVACY.md](PRIVACY.md), or run **Settings → Privacy → Run network check**.
- **Deletes are safe:** deleted files go to the vault's `.trash/` folder.

## Two ways to run it

### 1. Single HTML file (nothing to install)
`dist/index.html` is the whole app in one file. Open it in **Chrome or Microsoft Edge** (they support opening a folder on disk), click **Open folder as vault**, and pick your vault folder. The browser asks once for permission to edit files in that folder.

Notes for the browser version:
- Firefox and Safari can't open folders on disk, so only the demo vault works there.
- A few shortcuts belong to the browser (Ctrl+N, Ctrl+T, Ctrl+W). Use **Alt+N**, **Alt+T**, **Alt+W** instead, or the desktop app.

### 2. Desktop app (portable, no installer)
Needs [Node.js](https://nodejs.org) 18+ on the machine that builds it.

```bash
npm install
```

```bash
npm run package:win
```

That produces `release/Cairn-win32-x64/`. Copy the folder anywhere and run `Cairn.exe`; nothing gets installed.

Mermaid diagrams are an optional extra, because Mermaid is by far the biggest download (about 200 MB of packages). Without it, ` ```mermaid ` blocks show as plain code and everything else works. To include diagrams, run this once before `package:win` (and again after any later `npm install`, which removes it):

```bash
npm run diagrams
```

The GitHub build below always includes diagrams. Use `package:mac` or `package:linux` for other systems. To keep Cairn's own config next to the app (e.g. on a USB stick), set the environment variable `CAIRN_USER_DATA` to a folder path.

No Node.js on your work computer? Push this project to a GitHub repository and run the **Build portable apps** workflow (Actions tab → Run workflow). It produces downloadable Windows, macOS and Linux folders plus the single HTML file.

**Window flickers or flashes black?** Some graphics drivers (often with a dock, a very large screen or a laptop with two graphics chips) lose the window's picture between frames, so it goes black and only the parts that just changed are drawn again. Turn off **Settings → Appearance → Hardware acceleration** and click **Restart Cairn**. Cairn then draws on the processor instead. The setting is kept for that computer, not in the vault. If the window is too broken to reach Settings, start it once with `Cairn.exe --disable-gpu`.

To run from source while developing:

```bash
npm run app
```

## Features

| Area | What's there |
| --- | --- |
| Editor | Live Preview (syntax hides when the cursor leaves), Source mode, Reading view (Ctrl+E), inline title rename, autosave, folding, find/replace, multiple cursors |
| Markdown | LaTeX math (`$inline$`, `$$display$$`, rendered with KaTeX), wikilinks with aliases, headings and block refs (`[[Note#Heading]]`, `[[Note#^id]]`), embeds (`![[Note]]`, sections, images, PDFs, audio, video), callouts (all types, foldable), tables, task lists, highlights, comments (`%% %%`), footnotes, frontmatter properties, code highlighting |
| Linking | `[[` autocomplete (notes, aliases, headings, blocks), `#` tag autocomplete, backlinks + unlinked mentions (with one-click linking), outgoing links, renames/moves update every link, page preview on hover (Ctrl+hover in the editor) |
| Navigation | File explorer (drag & drop, context menus, sorting), quick switcher (Ctrl+O), command palette (Ctrl+P), search with `tag:` `path:` `file:` `"phrase"` `-exclude` (Ctrl+Shift+F), tags pane, bookmarks (imports `.obsidian/bookmarks.json`), outline, tabs, split panes, back/forward |
| Graph | Global graph (Ctrl+G) and local graph, filters, color groups, forces, depth |
| Canvas | `.canvas` (JSON Canvas) boards with text, note, link and group cards, connections, colors, undo |
| Bases | `.base` files, ` ```base ` blocks and embeds: filters, formulas, table/cards/list views, sorting, grouping, summaries, editable cells |
| Diagrams | Mermaid code blocks (flowcharts, sequence diagrams and more), following the app theme. Optional: `npm run diagrams` |
| Properties & tables | Typed property editor in Live Preview and reading view (dates, checkboxes, tags, lists; reads `.obsidian/types.json`), tables edited in place with row/column tools |
| Search | `OR`, `-exclude`, `( )`, `"phrases"`, `/regex/`, `tag:` `path:` `file:` `content:` `line:` `block:` `section:` `task:` operators, `[property:value]`; vault-wide find & replace; ` ```query ` blocks |
| Composer & blocks | Extract selection to a new note, merge notes, copy link/embed to a block (creates `^ids`), block autocomplete (`[[Note#^`, `[[^^`) |
| Safety | File recovery: earlier versions of every note (even deleted ones) with diff and restore |
| Output & look | Export to PDF, CSS snippets (`.obsidian/snippets` works), Vim key bindings |
| Timeline | Year plan built from your notes: a lane per project, phases as bars (the bullets in a phase note are its steps) that can end at a milestone, milestones as gates with the tasks needed for them and the tasks that wait for them, deliverables with their status, a timeline per top-level folder (each in its own colour), milestones that start rough and get sharper, drag to move or stretch, phases that wait for each other (`after:`) and push what comes after, "next up" countdowns and phase states (finished, in progress, running late), slip tracking ("was March, now May"), project status and dates, a Feed view of one project, export to PDF or PNG for status meetings, keyboard control, undo for every change, a "no date yet" tray you drag onto the lanes or Agenda months, and ` ```timeline ` blocks inside notes |
| Daily notes & templates | Today / previous / next daily note, template insertion with `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}` |
| Tasks | TaskNotes-compatible task notes: list, kanban and agenda views, natural-language quick add, reads `.obsidian/plugins/tasknotes/data.json` |

## Timeline: plan rough, sharpen later

Open it from the ribbon or with the command **Timeline: Open timeline**. It is built from ordinary notes:

- **Milestone:** a gate you pass, like "Method chosen": a note tagged `#milestone`. You mark it as passed yourself (it's saved as `status: passed`). Bullets under a `## Done when` heading say what has to be true first; add them in the side panel or in the note. A rough date or a period on a milestone means you're not sure *when* yet, not that it takes that long.
- **Tasks on a milestone:** a task note with `before: "[[Method chosen]]"` is needed to pass it; one with `after: "[[Method chosen]]"` waits for it. (A task whose project is a milestone counts as `before:`, the older way.) The block is soft: you can still start a waiting task, Cairn just asks first, on the timeline and in the Tasks view, which marks it "Waiting for Method chosen". Passing the milestone opens it up.
- **Deliverable:** something you hand over on a date, like a paper, a report or an abstract: a note tagged `#deliverable` with `due:`, a `status:` of planned, drafting, submitted or accepted, and optionally `for:` (who it goes to) and `kind:`. It blocks nothing, but it can wait for a milestone with `after:`; it's drawn dashed until that milestone is passed.
- **Phase:** a stretch of work you're in, like "Build": a note tagged `#phase`, drawn as a tint over its months. The bullets in it (under a `## Track` heading if there is one) are a light checklist of steps along the phase. Start a bullet with a date to place it, tick it to mark it done, or link a milestone note to tie that milestone to the phase.
- **A phase can end at a milestone:** write `end: "[[Beta live]]"`, pick the milestone under **Ends at** in the side panel, or drag the end of the bar onto the milestone. The phase then ends whenever that milestone is: move the milestone and the bar stretches with it; move the phase and the milestone comes along.
- **A phase can wait for another:** write `after: "[[Design]]"` (or a list, `after: ["[[Design]]", "[[Sign-off]]"]`), pick it under **Starts after** in the side panel, or drag the start of the bar onto the end of a phase or onto a milestone. It then can't start before that phase is finished (or that milestone is passed). If the one it waits for slips, it is pushed later, and so is whatever waits for it, keeping their lengths. A phase with `after:` but no start of its own simply starts right after it. Dependencies are drawn as arrows between the bars; one that has been broken by hand shows in red, with a button in the panel to fix it.
- **Project:** `project: "[[Some project]]"` on a milestone, phase or deliverable puts it in that project's lane. Click the project's name to see how it's going (more below).
- **Timelines:** each top-level folder is a timeline of its own, with its own colour (violet, gold, magenta, cyan, then round again; right-click a timeline's tab to change it, saved in `.cairn/settings.json`). A note somewhere else can join one with `timeline: Study`. The tabs above the plan show all timelines stacked, or one at a time, and filter the Lanes, Agenda and Feed alike. **Fold timelines** folds each one to a single line of its milestones and deliverables. New items go into the folder of the timeline you're looking at. To start one, use **New ▸ New timeline…** (or the **+** after the tabs, or the command **Timeline: Create new timeline**): give it a name and Cairn makes the folder and opens its tab, ready for its first milestone, phase or deliverable. The other timelines keep their colours. A timeline made this way shows even while it's empty (it's remembered in `.cairn/settings.json`), and while it's still empty you can take it away again by right-clicking its tab.

Tasks start folded under their milestone: the milestone says "3 tasks ▸". Click that (or select the milestone) to show them along the lane, needed ones left of the milestone's line and waiting ones right of it, with a lock. The **All tasks** switch opens every one. The Agenda and the Feed always list tasks, since they still need doing; in the Agenda, the chips **Milestones**, **Phases**, **Deliverables** and **Tasks** pick what to show.

Dates go in `date` (or `start` and `end` for a period) and can be as exact as you know them:

| You write | It means |
| --- | --- |
| *(nothing)* | No date yet. It waits in the lane's tray until you drag it onto a month. |
| `2027` | Sometime in 2027 |
| `2027-H1` | First half of the year |
| `2027-Q2` | Second quarter |
| `2027-06` | June |
| `2027-W24` | ISO week 24 |
| `2027-06-17` | An exact day |
| `start: 2027-06` and `end: 2027-06-30` | A period that starts sometime in June and ends on the 30th. Either end can be rough. |

Rough dates are drawn as dashed bars, exact days as diamonds, and a period fades at whichever end is rough. Select anything to sharpen its date in the side panel, mark a milestone as passed, set a deliverable's status, or tick off steps and tasks. A phase gets a **From** and a **To** there (and in the New phase form), each as rough or exact as you know it. To add to a project, click the **+** next to its name and pick milestone, phase or deliverable.

On the lanes you can drag a bar or milestone to move it, or drag either end of a bar to stretch it. An exact end snaps to whole weeks in the Year and Half views and to days in the Quarter view; a rough end stays rough and moves a month (or quarter, or week) at a time. Double-click an end to switch it between rough and exact. Items with no date yet can be dragged from the lane's tray onto the lane, or in the Agenda onto a month (or a quarter heading for "sometime that quarter"). Empty months show up there as faint slots for this. If you also open the vault in Obsidian and want its date picker to stay happy, keep rough dates in a property called `when` instead of `date`; Cairn reads either.

The toolbar shows what's **next up** (the next milestone, with a countdown like "in 9 days") and how many items are running late; click either to jump to it. The next milestone in each lane is marked, and late milestones say how late they are. Phases show their state: **finished** (end milestone passed or all steps ticked), **in progress**, **not started**, or **running late** (its end has passed with steps still open). The Agenda lists the same countdowns.

**Projects.** Each lane shows the project's status and when it runs. Set the status in the project's details (click its name): **On track**, **At risk**, **Off track** or **Done**, saved in the project note as `status: at risk`. Until you set one, Cairn works it out from the plan and shows it dashed: off track when something is late or planned after the project's end, at risk when something slipped, a phase starts too early, or the next milestone is close with most of its tasks still open. The project's dates are `start` and `end` in its note; without them the lane shows the span from its first to its last item. If a project has no note yet, setting a status or dates creates one.

**Slips.** The first time a date moves in the timeline, Cairn keeps the old one in the note as `baseline: 2027-03`. When something then lands outside its first window, it shows "was March" next to it, the panel says how far it slipped ("April 2027 → June 2027 · 2 months later"), and while it's selected its first spot is outlined on the lane. Sharpening a rough date inside its window ("Q2" to "May 14") isn't a slip. **Make June the plan** accepts a new date, and **Make today's dates the plan** in a project's details starts a fresh baseline for everything in it.

**Feed.** The third view tells the plan top to bottom, like a story: month by month, today in between, each milestone as a card with what's needed to pass it and what waits for it (tick tasks right there, or add one), deliverables with their status, and phases in between with their steps. Click a diamond to mark a milestone as passed. Pick one project or all of them in the toolbar.

**Export.** **Export** in the toolbar (or the commands **Timeline: Export to PDF…** and **Timeline: Export as image (PNG)…**) saves a picture of what the timeline shows now, in light colours whatever your theme: the months, today, each project with its status and dates, phases, milestones, slips and what waits for what, plus a legend so it reads on its own. The PDF can add a table with where each project stands (status, progress, next up, and what's late or slipped), and splits a long plan over pages. The PNG is twice screen size, sharp enough for slides; it can go to a file or straight into the vault, ready to embed in a meeting note. From the Feed it exports that one project, start to end. Everything is drawn on your machine; nothing is uploaded.

**Keyboard.** With the timeline in front, **↑** and **↓** step through projects and their items, **←** and **→** move the selected item one step of its own exactness (a day, or a week, a month, a quarter for a rough date), **Shift** with an arrow takes a bigger step (a week of days, a quarter of months), **Enter** opens its note, **Space** marks a milestone as passed and **Esc** lets go. Keyboard moves can be undone like any other.

Every change made in the timeline (moving, stretching, linking, editing in the panel, ticking steps and tasks, setting a project's status or dates) can be undone with **Ctrl+Z** and redone with **Ctrl+Shift+Z** (or the arrows in the toolbar), including everything a change pushed along with it. If a note was edited elsewhere in the meantime, Cairn won't overwrite it and tells you which note changed. Adding new milestones or phases isn't part of undo; delete the note to remove one.

Inside a note, a ` ```timeline ` block shows a compact timeline. Options are `project:`, `year:` (or `from:` and `months:`) and `view: agenda` or `view: feed`; lines that start with `-` are quick milestones typed right in the block.

## Keyboard shortcuts

| Shortcut | Action |
| --- | --- |
| Ctrl+O | Quick switcher |
| Ctrl+P | Command palette |
| Ctrl+N | New note |
| Ctrl+E | Toggle reading view |
| Ctrl+Shift+F | Search all notes |
| Ctrl+G | Graph view |
| Ctrl+, | Settings |
| Ctrl+B / Ctrl+I | Bold / italic |
| Ctrl+K | Insert link |
| Ctrl+Enter | Toggle checkbox |
| Ctrl+click | Open link in new tab |
| Alt+← / Alt+→ | Back / forward |
| Ctrl+\\ | Split right |
| Ctrl+Z / Ctrl+Shift+Z | Undo / redo in the timeline |
| ↑ / ↓ | Timeline: pick the previous / next project or item |
| ← / → (Shift for bigger steps) | Timeline: move the selected item earlier / later |
| Enter / Space / Esc | Timeline: open the note / mark the milestone as passed / let go |

(Cmd instead of Ctrl on macOS.)

## Development

```bash
npm run dev           # Vite dev server
npm run build         # type-check and build dist/index.html
npm test              # end-to-end tests in Chromium (editor, views, network lock)
npm run test:desktop  # also tests the Electron app against a real folder
```

The tests use Playwright: `npm i -D playwright && npx playwright install chromium`. Screenshots go to your temp folder (`cairn-shots`), or set `CAIRN_SHOTS`. On Linux without a display, the desktop test runs under `xvfb-run`.

Source layout: `src/core` (vault index, parser, renderer, settings), `src/editor` (CodeMirror 6 Live Preview), `src/ui` (workspace, sidebars, modals), `src/views` (markdown, graph, canvas), `src/features` (notes, daily notes, templates, tasks), `electron/` (desktop shell).
