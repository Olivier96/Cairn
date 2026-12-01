import { app } from '../app';
import { debounce } from '../core/events';
import type { TFile } from '../core/vault';
import { IMAGE_EXTS } from '../core/vault';
import { basename, dirname } from '../fs/types';
import { h, icon, clear, isMod } from './dom';
import { showMenu, MenuEntry } from './menu';
import { Panel, panelHeader } from './sidebar';

type Sort = 'name-asc' | 'name-desc' | 'mtime-new' | 'mtime-old';

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export class FileExplorer implements Panel {
  id = 'files';
  title = 'Files';
  icon = 'Folder';
  el: HTMLElement;
  tree: HTMLElement;
  collapsed = new Set<string>();
  expandedInit = false;
  sort: Sort = 'name-asc';
  private rows = new Map<string, HTMLElement>();
  private refresh = debounce(() => this.render(), 120);

  constructor() {
    this.tree = h('div', { class: 'nav-files' });
    this.el = h('div', null,
      panelHeader(
        { icon: 'FilePlus', title: 'New note', onClick: () => void app.notes.createNote(this.selectedFolder()) },
        { icon: 'FolderPlus', title: 'New folder', onClick: () => void app.notes.createFolder(this.selectedFolder()) },
        { icon: 'ArrowUpDown', title: 'Change sort order', onClick: (e) => this.sortMenu(e) },
        { icon: 'ListTree', title: 'Collapse all', onClick: () => { app.vault.folders.forEach((f) => this.collapsed.add(f)); this.render(); app.workspace.emit('layout-change'); } },
      ),
      this.tree);
    this.tree.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('text/cairn-path')) {
        e.preventDefault();
        const row = (e.target as HTMLElement).closest<HTMLElement>('.nav-item');
        this.tree.querySelectorAll('.is-drop-target').forEach((x) => x.classList.remove('is-drop-target'));
        const folder = row ? (row.dataset.folder != null ? row : row.parentElement?.closest<HTMLElement>('.nav-folder')?.querySelector<HTMLElement>(':scope > .nav-item')) : null;
        (folder ?? this.tree).classList.add('is-drop-target');
      }
    });
    this.tree.addEventListener('dragleave', (e) => {
      if (e.target === this.tree) this.tree.classList.remove('is-drop-target');
    });
    this.tree.addEventListener('drop', (e) => {
      const path = e.dataTransfer?.getData('text/cairn-path');
      this.tree.querySelectorAll('.is-drop-target').forEach((x) => x.classList.remove('is-drop-target'));
      this.tree.classList.remove('is-drop-target');
      if (!path) return;
      e.preventDefault();
      const row = (e.target as HTMLElement).closest<HTMLElement>('.nav-item');
      let target = '';
      if (row) target = row.dataset.folder ?? dirname(row.dataset.path ?? '');
      void app.notes.move(path, target);
    });
    this.tree.addEventListener('contextmenu', (e) => {
      if ((e.target as HTMLElement).closest('.nav-item')) return;
      showMenu(e, this.folderMenu(''));
    });
    app.vault.on('changed', () => this.refresh());
    app.workspace.on('active-leaf-change', () => this.highlightActive());
    app.workspace.on('reveal-file', (path: string) => this.reveal(path));
  }

  onShow(): void {
    this.render();
  }

  private selectedFolder(): string {
    const f = app.workspace.getActiveFile();
    return app.settings.newFileLocation === 'current' && f ? f.parent : app.notes.newNoteFolder();
  }

  private sortMenu(e: MouseEvent): void {
    const opt = (title: string, s: Sort): MenuEntry => ({ title, checked: this.sort === s, onClick: () => { this.sort = s; this.render(); app.workspace.emit('layout-change'); } });
    showMenu(e, [opt('File name (A to Z)', 'name-asc'), opt('File name (Z to A)', 'name-desc'), opt('Modified time (new to old)', 'mtime-new'), opt('Modified time (old to new)', 'mtime-old')]);
  }

  render(): void {
    if (!app.vault) return;
    if (!this.expandedInit) {
      // First run: start with every folder collapsed, like a fresh vault.
      app.vault.folders.forEach((f) => this.collapsed.add(f));
      this.expandedInit = true;
    }
    const scroll = this.tree.scrollTop;
    clear(this.tree);
    this.rows.clear();
    const children = new Map<string, { folders: string[]; files: TFile[] }>();
    const get = (p: string) => {
      let c = children.get(p);
      if (!c) children.set(p, (c = { folders: [], files: [] }));
      return c;
    };
    for (const folder of app.vault.folders) get(dirname(folder)).folders.push(folder);
    for (const file of app.vault.files.values()) get(file.parent).files.push(file);
    const cmpName = (a: string, b: string) => collator.compare(a, b) * (this.sort === 'name-desc' ? -1 : 1);
    const build = (parent: string, container: HTMLElement, depth: number) => {
      const c = children.get(parent);
      if (!c) return;
      c.folders.sort((a, b) => cmpName(basename(a), basename(b)));
      for (const folder of c.folders) {
        const isCollapsed = this.collapsed.has(folder);
        const row = h('div', { class: 'nav-item nav-folder-title', draggable: true, style: { paddingLeft: `${8 + depth * 16}px` }, dataset: { folder } },
          h('span', { class: `nav-chevron${isCollapsed ? ' is-collapsed' : ''}` }, icon('ChevronDown', 14)),
          h('span', { class: 'nav-item-name nav-folder-title-content' }, basename(folder)));
        const wrap = h('div', { class: 'nav-folder' }, row);
        const kids = h('div', { class: 'nav-folder-children' });
        if (!isCollapsed) build(folder, kids, depth + 1);
        wrap.appendChild(kids);
        row.addEventListener('click', () => {
          if (this.collapsed.has(folder)) this.collapsed.delete(folder);
          else this.collapsed.add(folder);
          this.render();
          app.workspace.emit('layout-change');
        });
        row.addEventListener('contextmenu', (e) => showMenu(e, this.folderMenu(folder)));
        row.addEventListener('dragstart', (e) => e.dataTransfer?.setData('text/cairn-path', folder));
        this.rows.set(folder, row);
        container.appendChild(wrap);
      }
      const files = [...c.files];
      if (this.sort.startsWith('mtime')) files.sort((a, b) => (b.mtime - a.mtime) * (this.sort === 'mtime-new' ? 1 : -1));
      else files.sort((a, b) => cmpName(a.name, b.name));
      for (const file of files) {
        const row = h('div', { class: 'nav-item nav-file nav-file-title', draggable: true, style: { paddingLeft: `${8 + depth * 16 + 18}px` }, dataset: { path: file.path } },
          h('span', { class: 'nav-item-name nav-file-title-content' }, file.basename),
          file.ext !== 'md' ? h('span', { class: 'nav-file-tag' }, file.ext) : null);
        row.addEventListener('click', (e) => void app.workspace.openFile(file.path, { newTab: isMod(e) }));
        row.addEventListener('auxclick', (e) => {
          if (e.button === 1) void app.workspace.openFile(file.path, { newTab: true });
        });
        row.addEventListener('contextmenu', (e) => showMenu(e, this.fileMenu(file)));
        row.addEventListener('dragstart', (e) => {
          e.dataTransfer?.setData('text/cairn-path', file.path);
          e.dataTransfer?.setData('text/cairn-file', file.path);
          e.dataTransfer?.setData('text/plain', app.notes.linkTo(file, '', IMAGE_EXTS.has(file.ext)));
        });
        this.rows.set(file.path, row);
        container.appendChild(row);
      }
    };
    build('', this.tree, 0);
    if (!app.vault.files.size) this.tree.appendChild(h('div', { class: 'pane-empty' }, 'No files yet. Create a note to get started.'));
    this.tree.scrollTop = scroll;
    this.highlightActive();
  }

  private highlightActive(): void {
    this.tree.querySelectorAll('.is-active').forEach((el) => el.classList.remove('is-active'));
    const f = app.workspace.getActiveFile();
    if (f) this.rows.get(f.path)?.classList.add('is-active');
  }

  reveal(path: string): void {
    let p = dirname(path);
    while (p) {
      this.collapsed.delete(p);
      p = dirname(p);
    }
    app.layout.left.show('files');
    this.render();
    this.rows.get(path)?.scrollIntoView({ block: 'center' });
  }

  private fileMenu(file: TFile): MenuEntry[] {
    return [
      { title: 'Open in new tab', icon: 'Plus', onClick: () => void app.workspace.openFile(file.path, { newTab: true }) },
      { title: 'Open to the right', icon: 'Columns2', onClick: () => void app.workspace.openFile(file.path, { split: true }) },
      'separator',
      { title: 'Rename…', icon: 'Pencil', onClick: () => void app.notes.rename(file.path) },
      { title: 'Move file to…', icon: 'FolderInput', onClick: () => void app.notes.promptMove(file.path) },
      { title: 'Make a copy', icon: 'Copy', onClick: () => void app.notes.duplicate(file.path) },
      { title: 'Bookmark', icon: 'Bookmark', onClick: () => app.emit('bookmark', { type: 'file', path: file.path }) },
      { title: 'Copy path', icon: 'Link', onClick: () => void navigator.clipboard?.writeText(file.path) },
      'separator',
      { title: 'Delete', icon: 'Trash2', danger: true, onClick: () => void app.notes.delete(file.path) },
    ];
  }

  private folderMenu(folder: string): MenuEntry[] {
    const items: MenuEntry[] = [
      { title: 'New note', icon: 'FilePlus', onClick: () => void app.notes.createNote(folder) },
      { title: 'New canvas', icon: 'LayoutDashboard', onClick: () => void app.notes.createCanvas(folder) },
      { title: 'New base', icon: 'Rows3', onClick: () => app.commands.run('new-base') },
      { title: 'New folder', icon: 'FolderPlus', onClick: () => void app.notes.createFolder(folder) },
    ];
    if (folder) {
      items.push(
        'separator',
        { title: 'Rename…', icon: 'Pencil', onClick: () => void app.notes.rename(folder) },
        { title: 'Move folder to…', icon: 'FolderInput', onClick: () => void app.notes.promptMove(folder) },
        { title: 'Bookmark', icon: 'Bookmark', onClick: () => app.emit('bookmark', { type: 'folder', path: folder }) },
        'separator',
        { title: 'Delete', icon: 'Trash2', danger: true, onClick: () => void app.notes.delete(folder) },
      );
    }
    return items;
  }

  serialize(): unknown {
    return { collapsed: [...this.collapsed], sort: this.sort };
  }

  restore(d: any): void {
    if (Array.isArray(d?.collapsed)) {
      this.collapsed = new Set(d.collapsed);
      this.expandedInit = true;
    }
    if (d?.sort) this.sort = d.sort;
  }
}
