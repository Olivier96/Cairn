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

That produces `release/Cairn-win32-x64/`. Copy the folder anywhere and run `Cairn.exe`; nothing gets installed. Use `package:mac` or `package:linux` for other systems. To keep Cairn's own config next to the app (e.g. on a USB stick), set the environment variable `CAIRN_USER_DATA` to a folder path.

No Node.js on your work computer? Push this project to a GitHub repository and run the **Build portable apps** workflow (Actions tab → Run workflow). It produces downloadable Windows, macOS and Linux folders plus the single HTML file.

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
| Diagrams | Mermaid code blocks (flowcharts, sequence diagrams and more), following the app theme |
| Properties & tables | Typed property editor in Live Preview and reading view (dates, checkboxes, tags, lists; reads `.obsidian/types.json`), tables edited in place with row/column tools |
| Search | `OR`, `-exclude`, `( )`, `"phrases"`, `/regex/`, `tag:` `path:` `file:` `content:` `line:` `block:` `section:` `task:` operators, `[property:value]`; vault-wide find & replace; ` ```query ` blocks |
| Composer & blocks | Extract selection to a new note, merge notes, copy link/embed to a block (creates `^ids`), block autocomplete (`[[Note#^`, `[[^^`) |
| Safety | File recovery: earlier versions of every note (even deleted ones) with diff and restore |
| Output & look | Export to PDF, CSS snippets (`.obsidian/snippets` works), Vim key bindings |
| Daily notes & templates | Today / previous / next daily note, template insertion with `{{title}}`, `{{date}}`, `{{time}}`, `{{date:FORMAT}}` |
| Tasks | TaskNotes-compatible task notes: list, kanban and agenda views, natural-language quick add, reads `.obsidian/plugins/tasknotes/data.json` |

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
