import { app } from '../app';
import { debounce } from '../core/events';
import type { TFile } from '../core/vault';
import { escapeRe } from '../core/vault';
import { basename } from '../fs/types';
import { h, icon, clear, isMod } from './dom';
import { showMenu } from './menu';
import { Panel, panelHeader } from './sidebar';

// ------------------------------------------------------------------ search
// The search engine and panel live in ./search.ts; re-exported here for existing imports.
export { SearchPanel, runSearch, parseQuery } from './search';
export type { SearchHit } from './search';

// ------------------------------------------------------------------ tags

export class TagsPanel implements Panel {
  id = 'tags';
  title = 'Tags';
  icon = 'Tags';
  el: HTMLElement;
  list: HTMLElement;
  sortByCount = true;
  private refresh = debounce(() => this.render(), 300);

  constructor() {
    this.list = h('div', { class: 'tag-pane' });
    this.el = h('div', null, panelHeader({ icon: 'ArrowUpDown', title: 'Sort by count / name', onClick: () => { this.sortByCount = !this.sortByCount; this.render(); } }), this.list);
    app.vault.on('changed', () => {
      if (app.layout.left.isVisible(this)) this.refresh();
    });
  }

  onShow(): void {
    this.render();
  }

  render(): void {
    clear(this.list);
    interface Node { name: string; full: string; count: number; children: Map<string, Node> }
    const root: Node = { name: '', full: '', count: 0, children: new Map() };
    for (const { tag, count } of app.vault.tags().values()) {
      const parts = tag.slice(1).split('/');
      let node = root;
      let full = '#';
      for (const p of parts) {
        full += (full === '#' ? '' : '/') + p;
        let child = node.children.get(p.toLowerCase());
        if (!child) node.children.set(p.toLowerCase(), (child = { name: p, full, count: 0, children: new Map() }));
        child.count += count;
        node = child;
      }
    }
    const build = (node: Node, el: HTMLElement, depth: number) => {
      const kids = [...node.children.values()].sort((a, b) => (this.sortByCount ? b.count - a.count : 0) || a.name.localeCompare(b.name));
      for (const k of kids) {
        el.appendChild(h('div', { class: 'tag-row', style: { paddingLeft: `${10 + depth * 14}px` }, onclick: () => app.workspace.searchFor(`tag:${k.full}`) },
          h('span', { class: 'tag-name' }, depth ? k.name : `#${k.name}`), h('span', { class: 'tag-count' }, String(k.count))));
        build(k, el, depth + 1);
      }
    };
    build(root, this.list, 0);
    if (!root.children.size) this.list.appendChild(h('div', { class: 'pane-empty' }, 'No tags found.'));
  }
}

// ------------------------------------------------------------------ bookmarks

interface Bookmark {
  type: 'file' | 'folder' | 'search' | 'group';
  path?: string;
  subpath?: string;
  query?: string;
  title?: string;
  items?: Bookmark[];
}

export class BookmarksPanel implements Panel {
  id = 'bookmarks';
  title = 'Bookmarks';
  icon = 'Bookmark';
  el: HTMLElement;
  list: HTMLElement;
  items: Bookmark[] = [];

  constructor() {
    this.list = h('div', { class: 'bookmarks' });
    this.el = h('div', null, panelHeader({ icon: 'Plus', title: 'Bookmark current file', onClick: () => this.addCurrent() }), this.list);
    app.on('bookmark', (b: Bookmark) => this.add(b));
    app.vault.on('rename', (f: TFile, old: string) => {
      const walk = (list: Bookmark[]) => list.forEach((b) => {
        if (b.path === old) b.path = f.path;
        if (b.items) walk(b.items);
      });
      walk(this.items);
      void this.save();
      this.render();
    });
  }

  async load(): Promise<void> {
    const own = await app.vault.readJson<{ items: Bookmark[] }>('.cairn/bookmarks.json');
    const obs = own ? null : await app.vault.readJson<{ items: Bookmark[] }>('.obsidian/bookmarks.json');
    this.items = (own ?? obs)?.items ?? [];
    this.render();
  }

  private async save(): Promise<void> {
    await app.vault.writeJson('.cairn/bookmarks.json', { items: this.items });
  }

  addCurrent(): void {
    const f = app.workspace.getActiveFile();
    if (f) this.add({ type: 'file', path: f.path });
  }

  add(b: Bookmark): void {
    if (b.path && this.items.some((x) => x.path === b.path && x.type === b.type)) return;
    this.items.push(b);
    void this.save();
    this.render();
    app.layout.left.show('bookmarks');
  }

  onShow(): void {
    this.render();
  }

  render(): void {
    clear(this.list);
    const build = (items: Bookmark[], el: HTMLElement, depth: number, parent: Bookmark[]) => {
      for (const b of items) {
        const label = b.title || (b.type === 'search' ? b.query : b.path ? basename(b.path).replace(/\.md$/, '') : 'Group');
        const ic = b.type === 'folder' ? 'Folder' : b.type === 'search' ? 'Search' : b.type === 'group' ? 'Bookmark' : 'FileText';
        const row = h('div', { class: 'nav-item', style: { paddingLeft: `${8 + depth * 14}px` } }, icon(ic, 14), h('span', { class: 'nav-item-name' }, label ?? ''));
        const exists = b.type !== 'file' || app.vault.getFile(b.path ?? '');
        if (!exists) row.classList.add('is-unresolved');
        row.addEventListener('click', (e) => {
          if (b.type === 'file' && b.path) void app.workspace.openFile(b.path, { newTab: isMod(e), subpath: b.subpath });
          else if (b.type === 'folder' && b.path) app.workspace.revealFile(`${b.path}/`);
          else if (b.type === 'search' && b.query) app.workspace.searchFor(b.query);
        });
        row.addEventListener('contextmenu', (e) => showMenu(e, [{ title: 'Remove bookmark', icon: 'Trash2', danger: true, onClick: () => { parent.splice(parent.indexOf(b), 1); void this.save(); this.render(); } }]));
        el.appendChild(row);
        if (b.items) build(b.items, el, depth + 1, b.items);
      }
    };
    build(this.items, this.list, 0, this.items);
    if (!this.items.length) this.list.appendChild(h('div', { class: 'pane-empty' }, 'No bookmarks yet. Right-click a file to bookmark it.'));
  }
}

// ------------------------------------------------------------------ backlinks

function contextLine(text: string, from: number, to: number): HTMLElement {
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  let lineEnd = text.indexOf('\n', to);
  if (lineEnd < 0) lineEnd = text.length;
  const before = text.slice(Math.max(lineStart, from - 120), from);
  const after = text.slice(to, Math.min(lineEnd, to + 160));
  return h('div', { class: 'backlink-context' }, before.replace(/^\s*[-*+]\s+/, ''), h('mark', { class: 'search-match' }, text.slice(from, to)), after);
}

export class BacklinksPanel implements Panel {
  id = 'backlinks';
  title = 'Backlinks';
  icon = 'Link';
  el: HTMLElement;
  body: HTMLElement;
  showUnlinked = false;
  private refresh = debounce(() => this.render(), 250);

  constructor() {
    this.body = h('div', { class: 'backlinks' });
    this.el = h('div', null, this.body);
    app.workspace.on('active-leaf-change', () => this.refresh());
    app.vault.on('changed', () => {
      if (app.layout.right.isVisible(this)) this.refresh();
    });
  }

  onShow(): void {
    this.render();
  }

  render(): void {
    clear(this.body);
    const file = app.workspace.getActiveFile();
    if (!file) {
      this.body.appendChild(h('div', { class: 'pane-empty' }, 'No file open.'));
      return;
    }
    const links = app.vault.backlinks(file.path);
    this.body.appendChild(h('div', { class: 'panel-section-title' }, `Linked mentions`, h('span', { class: 'count' }, String(links.length))));
    for (const { source, refs } of links) {
      const text = app.vault.content.get(source) ?? '';
      const src = app.vault.getFile(source);
      const group = h('div', { class: 'backlink-group' },
        h('div', { class: 'backlink-title', onclick: (e: MouseEvent) => void app.workspace.openFile(source, { newTab: isMod(e) }) }, icon('FileText', 14), src?.basename ?? source));
      for (const r of refs.slice(0, 8)) {
        const ctx = contextLine(text, r.from, r.to);
        ctx.addEventListener('click', (e) => void app.workspace.openFile(source, { line: r.line, newTab: isMod(e) }));
        group.appendChild(ctx);
      }
      this.body.appendChild(group);
    }
    if (!links.length) this.body.appendChild(h('div', { class: 'pane-empty' }, 'No backlinks found.'));

    const unlinkedHeader = h('div', { class: 'panel-section-title clickable' }, h('span', { class: `nav-chevron${this.showUnlinked ? '' : ' is-collapsed'}` }, icon('ChevronDown', 14)), 'Unlinked mentions');
    unlinkedHeader.addEventListener('click', () => {
      this.showUnlinked = !this.showUnlinked;
      this.render();
    });
    this.body.appendChild(unlinkedHeader);
    if (!this.showUnlinked) return;
    const mentions = app.vault.unlinkedMentions(file.path);
    for (const m of mentions) {
      const group = h('div', { class: 'backlink-group' }, h('div', { class: 'backlink-title', onclick: () => void app.workspace.openFile(m.source) }, icon('FileText', 14), basename(m.source).replace(/\.md$/, '')));
      for (const l of m.lines) {
        const row = h('div', { class: 'backlink-context' }, l.text.trim().slice(0, 200),
          h('button', { class: 'btn btn-small', onclick: async (e: MouseEvent) => {
            e.stopPropagation();
            await linkMention(m.source, l.line, file);
          } }, 'Link'));
        row.addEventListener('click', () => void app.workspace.openFile(m.source, { line: l.line }));
        group.appendChild(row);
      }
      this.body.appendChild(group);
    }
    if (!mentions.length) this.body.appendChild(h('div', { class: 'pane-empty' }, 'No unlinked mentions.'));
  }
}

async function linkMention(source: string, line: number, target: TFile): Promise<void> {
  const text = await app.vault.read(source);
  const lines = text.split('\n');
  const names = [target.basename, ...(app.vault.meta.get(target.path)?.aliases ?? [])];
  for (const n of names) {
    const re = new RegExp(`(^|[^\\p{L}\\p{N}\\[])(${escapeRe(n)})($|[^\\p{L}\\p{N}\\]])`, 'iu');
    if (re.test(lines[line])) {
      const link = app.vault.linkText(target);
      lines[line] = lines[line].replace(re, (_m, a, word, b) => `${a}[[${link}${word === link ? '' : `|${word}`}]]${b}`);
      break;
    }
  }
  await app.vault.write(source, lines.join('\n'));
}

// ------------------------------------------------------------------ outgoing

export class OutgoingPanel implements Panel {
  id = 'outgoing';
  title = 'Outgoing links';
  icon = 'ArrowUpRight';
  el: HTMLElement;
  private refresh = debounce(() => this.render(), 250);

  constructor() {
    this.el = h('div', { class: 'outgoing' });
    app.workspace.on('active-leaf-change', () => this.refresh());
    app.vault.on('changed', () => {
      if (app.layout.right.isVisible(this)) this.refresh();
    });
  }

  onShow(): void {
    this.render();
  }

  render(): void {
    clear(this.el);
    const file = app.workspace.getActiveFile();
    if (!file) return;
    const res = app.vault.resolved.get(file.path) ?? new Map();
    const unres = app.vault.unresolved.get(file.path) ?? new Map();
    this.el.appendChild(h('div', { class: 'panel-section-title' }, 'Links', h('span', { class: 'count' }, String(res.size))));
    for (const target of res.keys()) {
      const f = app.vault.getFile(target);
      this.el.appendChild(h('div', { class: 'nav-item', onclick: (e: MouseEvent) => void app.workspace.openFile(target, { newTab: isMod(e) }) }, icon(f?.ext === 'md' ? 'FileText' : 'File', 14), h('span', { class: 'nav-item-name' }, f?.basename ?? target)));
    }
    this.el.appendChild(h('div', { class: 'panel-section-title' }, 'Unresolved links', h('span', { class: 'count' }, String(unres.size))));
    for (const link of unres.keys()) {
      this.el.appendChild(h('div', { class: 'nav-item is-unresolved', title: 'Click to create', onclick: () => void app.workspace.openLinkText(link, file.path) }, icon('FilePlus', 14), h('span', { class: 'nav-item-name' }, link)));
    }
  }
}

// ------------------------------------------------------------------ outline

export class OutlinePanel implements Panel {
  id = 'outline';
  title = 'Outline';
  icon = 'List';
  el: HTMLElement;
  private refresh = debounce(() => this.render(), 250);

  constructor() {
    this.el = h('div', { class: 'outline' });
    app.workspace.on('active-leaf-change', () => this.refresh());
    app.vault.on('modify', () => {
      if (app.layout.right.isVisible(this)) this.refresh();
    });
  }

  onShow(): void {
    this.render();
  }

  render(): void {
    clear(this.el);
    const file = app.workspace.getActiveFile();
    const meta = file ? app.vault.meta.get(file.path) : null;
    if (!file || !meta?.headings.length) {
      this.el.appendChild(h('div', { class: 'pane-empty' }, 'No headings in this note.'));
      return;
    }
    const min = Math.min(...meta.headings.map((x) => x.level));
    for (const hd of meta.headings) {
      this.el.appendChild(h('div', { class: `outline-item level-${hd.level}`, style: { paddingLeft: `${10 + (hd.level - min) * 14}px` }, onclick: () => void app.workspace.openFile(file.path, { line: hd.line }) }, hd.text.replace(/\[\[([^\]|]*\|)?([^\]]*)\]\]/g, '$2')));
    }
  }
}
