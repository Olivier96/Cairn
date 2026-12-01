import { app } from '../app';
import { Emitter } from '../core/events';
import type { TFile } from '../core/vault';
import { parseLinkText } from '../core/parse';
import { h, icon, clear } from './dom';
import { showMenu } from './menu';
import { notice } from './modal';

export interface ViewState {
  type: string;
  file?: string;
  state?: Record<string, any>;
}

export interface OpenOptions {
  newTab?: boolean;
  split?: boolean;
  /** "#Heading" / "#^block" */
  subpath?: string;
  line?: number;
  focus?: boolean;
  mode?: 'live' | 'source' | 'reading';
}

export abstract class View {
  el: HTMLElement;
  file: TFile | null = null;
  abstract readonly type: string;

  constructor(public leaf: Leaf) {
    this.el = h('div', { class: 'view' });
  }

  abstract getTitle(): string;
  getIcon(): string {
    return 'File';
  }
  async setState(_state: ViewState, _opts?: OpenOptions): Promise<void> {}
  getState(): ViewState {
    return { type: this.type, file: this.file?.path };
  }
  /** True if this view can show `state` without being recreated. */
  canShow(state: ViewState): boolean {
    return state.type === this.type && !!state.file && state.file === this.file?.path;
  }
  onShow(): void {}
  onHide(): void {}
  onClose(): void {}
  focus(): void {}
  onFileRenamed(): void {
    this.leaf.updateHeader();
  }
}

type ViewFactory = (leaf: Leaf) => View;

let leafIds = 0;

export class Leaf {
  id = ++leafIds;
  view!: View;
  tabEl: HTMLElement;
  back: ViewState[] = [];
  forward: ViewState[] = [];
  pinned = false;

  constructor(public pane: Pane) {
    this.tabEl = h('div', { class: 'tab workspace-tab-header', draggable: true });
    this.tabEl.addEventListener('mousedown', (e) => {
      if (e.button === 1) {
        e.preventDefault();
        this.close();
      } else if (e.button === 0) this.pane.workspace.setActiveLeaf(this, true);
    });
    this.tabEl.addEventListener('contextmenu', (e) =>
      showMenu(e, [
        { title: 'Close', icon: 'X', onClick: () => this.close() },
        { title: 'Close others', icon: 'X', onClick: () => this.pane.leaves.filter((l) => l !== this).forEach((l) => l.close()) },
        'separator',
        { title: this.pinned ? 'Unpin' : 'Pin', icon: 'Pin', onClick: () => { this.pinned = !this.pinned; this.updateHeader(); } },
        { title: 'Split right', icon: 'Columns2', onClick: () => void this.pane.workspace.splitLeaf(this) },
        ...(this.view?.file
          ? ([
              'separator',
              { title: 'Reveal file in navigation', icon: 'FolderOpen', onClick: () => app.workspace.revealFile(this.view.file!.path) },
              { title: 'Copy path', icon: 'Copy', onClick: () => void navigator.clipboard?.writeText(this.view.file!.path) },
            ] as const)
          : []),
      ]),
    );
    this.tabEl.addEventListener('dragstart', (e) => {
      e.dataTransfer?.setData('text/cairn-leaf', String(this.id));
      if (this.view?.file) e.dataTransfer?.setData('text/cairn-file', this.view.file.path);
    });
    this.tabEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('text/cairn-leaf')) e.preventDefault();
    });
    this.tabEl.addEventListener('drop', (e) => {
      const id = Number(e.dataTransfer?.getData('text/cairn-leaf'));
      const leaf = this.pane.workspace.allLeaves().find((l) => l.id === id);
      if (!leaf || leaf === this) return;
      e.preventDefault();
      this.pane.workspace.moveLeaf(leaf, this.pane, this.pane.leaves.indexOf(this));
    });
  }

  async open(state: ViewState, opts: OpenOptions = {}, record = true): Promise<void> {
    const ws = this.pane.workspace;
    if (this.view && this.view.canShow(state)) {
      await this.view.setState(state, opts);
      this.updateHeader();
      return;
    }
    const factory = ws.viewFactories.get(state.type) ?? ws.viewFactories.get('empty')!;
    if (this.view && record && this.view.type !== 'empty') {
      this.back.push(this.view.getState());
      if (this.back.length > 50) this.back.shift();
      this.forward = [];
    }
    this.setView(factory(this));
    await this.view.setState(state, opts);
    this.updateHeader();
    ws.emit('layout-change');
    if (ws.activeLeaf === this) ws.emit('active-leaf-change', this);
    if (this.view.file) ws.addRecent(this.view.file.path);
  }

  private setView(view: View): void {
    if (this.view) {
      this.view.onHide();
      this.view.onClose();
      this.view.el.remove();
    }
    this.view = view;
    view.el.classList.add(`view-${view.type}`, 'workspace-leaf-content');
    view.el.dataset.type = view.type;
    this.pane.contentEl.appendChild(view.el);
    view.el.hidden = this.pane.activeLeaf !== this;
    if (!view.el.hidden) view.onShow();
  }

  async goBack(): Promise<void> {
    const prev = this.back.pop();
    if (!prev) return;
    this.forward.push(this.view.getState());
    await this.open(prev, {}, false);
  }

  async goForward(): Promise<void> {
    const next = this.forward.pop();
    if (!next) return;
    this.back.push(this.view.getState());
    await this.open(next, {}, false);
  }

  updateHeader(): void {
    clear(this.tabEl);
    const title = this.view?.getTitle() ?? 'New tab';
    this.tabEl.title = this.view?.file?.path ?? title;
    this.tabEl.append(
      h('span', { class: 'tab-icon' }, icon(this.view?.getIcon() ?? 'File', 14)),
      h('span', { class: 'tab-title' }, title),
      this.pinned
        ? h('span', { class: 'tab-pin clickable-icon', onclick: (e: MouseEvent) => { e.stopPropagation(); this.pinned = false; this.updateHeader(); } }, icon('Pin', 12))
        : h('span', { class: 'tab-close clickable-icon', onmousedown: (e: MouseEvent) => e.stopPropagation(), onclick: (e: MouseEvent) => { e.stopPropagation(); this.close(); } }, icon('X', 13)),
    );
    if (this.pane.workspace.activeLeaf === this) this.pane.workspace.emit('title-change', this);
  }

  close(): void {
    this.pane.removeLeaf(this);
  }

  destroy(): void {
    this.view?.onHide();
    this.view?.onClose();
    this.view?.el.remove();
    this.tabEl.remove();
  }
}

export class Pane {
  el: HTMLElement;
  tabsEl: HTMLElement;
  contentEl: HTMLElement;
  leaves: Leaf[] = [];
  activeLeaf: Leaf | null = null;

  constructor(public workspace: Workspace) {
    this.tabsEl = h('div', { class: 'tabs' });
    const header = h('div', { class: 'pane-header' },
      h('div', { class: 'nav-buttons' },
        h('button', { class: 'clickable-icon', title: 'Navigate back', onclick: () => void this.activeLeaf?.goBack() }, icon('ArrowLeft', 16)),
        h('button', { class: 'clickable-icon', title: 'Navigate forward', onclick: () => void this.activeLeaf?.goForward() }, icon('ArrowRight', 16))),
      this.tabsEl,
      h('button', { class: 'clickable-icon new-tab', title: 'New tab', onclick: () => void this.newTab() }, icon('Plus', 16)),
      h('button', { class: 'clickable-icon', title: 'More', onclick: (e: MouseEvent) => showMenu(e, [
        { title: 'Split right', icon: 'Columns2', onClick: () => this.activeLeaf && void workspace.splitLeaf(this.activeLeaf) },
        { title: 'Close all tabs in this pane', icon: 'X', onClick: () => [...this.leaves].forEach((l) => l.close()) },
      ]) }, icon('Ellipsis', 16)));
    this.contentEl = h('div', { class: 'pane-content' });
    this.el = h('div', { class: 'pane' }, header, this.contentEl);
    this.el.addEventListener('mousedown', () => {
      if (this.activeLeaf && workspace.activeLeaf !== this.activeLeaf) workspace.setActiveLeaf(this.activeLeaf);
    }, true);
    this.tabsEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types.includes('text/cairn-leaf')) e.preventDefault();
    });
    this.tabsEl.addEventListener('drop', (e) => {
      if (e.target !== this.tabsEl) return;
      const id = Number(e.dataTransfer?.getData('text/cairn-leaf'));
      const leaf = workspace.allLeaves().find((l) => l.id === id);
      if (leaf) workspace.moveLeaf(leaf, this, this.leaves.length);
    });
  }

  addLeaf(index = this.leaves.length): Leaf {
    const leaf = new Leaf(this);
    this.leaves.splice(index, 0, leaf);
    this.renderTabs();
    return leaf;
  }

  async newTab(): Promise<Leaf> {
    const idx = this.activeLeaf ? this.leaves.indexOf(this.activeLeaf) + 1 : this.leaves.length;
    const leaf = this.addLeaf(idx);
    await leaf.open({ type: 'empty' }, {}, false);
    this.workspace.setActiveLeaf(leaf, true);
    return leaf;
  }

  renderTabs(): void {
    for (const l of this.leaves) this.tabsEl.appendChild(l.tabEl);
  }

  setActive(leaf: Leaf): void {
    if (this.activeLeaf === leaf) return;
    const prev = this.activeLeaf;
    this.activeLeaf = leaf;
    for (const l of this.leaves) {
      l.tabEl.classList.toggle('is-active', l === leaf);
      if (!l.view) continue;
      const hidden = l !== leaf;
      if (l.view.el.hidden !== hidden) {
        l.view.el.hidden = hidden;
        if (hidden) l.view.onHide();
      }
    }
    if (leaf.view) leaf.view.onShow();
    void prev;
  }

  removeLeaf(leaf: Leaf): void {
    const idx = this.leaves.indexOf(leaf);
    if (idx < 0) return;
    this.leaves.splice(idx, 1);
    leaf.destroy();
    const ws = this.workspace;
    if (!this.leaves.length) {
      if (ws.panes.length > 1) {
        ws.removePane(this);
        return;
      }
      void this.newTab();
      return;
    }
    if (this.activeLeaf === leaf) {
      this.activeLeaf = null;
      const next = this.leaves[Math.min(idx, this.leaves.length - 1)];
      ws.setActiveLeaf(next, true);
    }
    ws.emit('layout-change');
  }
}

export class Workspace extends Emitter {
  el: HTMLElement;
  panes: Pane[] = [];
  activeLeaf: Leaf | null = null;
  viewFactories = new Map<string, ViewFactory>();
  extensions = new Map<string, string>();
  recent: string[] = [];

  constructor() {
    super();
    this.el = h('div', { class: 'workspace workspace-split mod-root' });
  }

  registerView(type: string, factory: ViewFactory, exts: string[] = []): void {
    this.viewFactories.set(type, factory);
    for (const e of exts) this.extensions.set(e, type);
  }

  viewTypeFor(file: TFile): string {
    return this.extensions.get(file.ext) ?? 'unknown';
  }

  allLeaves(): Leaf[] {
    return this.panes.flatMap((p) => p.leaves);
  }

  leavesOfType(type: string): Leaf[] {
    return this.allLeaves().filter((l) => l.view?.type === type);
  }

  addPane(index = this.panes.length): Pane {
    const pane = new Pane(this);
    this.panes.splice(index, 0, pane);
    this.renderPanes();
    return pane;
  }

  removePane(pane: Pane): void {
    const idx = this.panes.indexOf(pane);
    if (idx < 0) return;
    pane.leaves.forEach((l) => l.destroy());
    this.panes.splice(idx, 1);
    this.renderPanes();
    const next = this.panes[Math.max(0, idx - 1)];
    if (next?.activeLeaf) this.setActiveLeaf(next.activeLeaf, true);
    this.emit('layout-change');
  }

  private renderPanes(): void {
    clear(this.el);
    this.panes.forEach((p, i) => {
      if (i > 0) {
        const handle = h('div', { class: 'pane-resizer' });
        handle.addEventListener('mousedown', (e) => this.dragResize(e, i));
        this.el.appendChild(handle);
      }
      this.el.appendChild(p.el);
    });
  }

  private dragResize(e: MouseEvent, i: number): void {
    e.preventDefault();
    const left = this.panes[i - 1].el;
    const right = this.panes[i].el;
    const startX = e.clientX;
    const lw = left.getBoundingClientRect().width;
    const rw = right.getBoundingClientRect().width;
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      const a = Math.max(200, lw + dx);
      const b = Math.max(200, rw - dx);
      left.style.flex = `${a} 1 0`;
      right.style.flex = `${b} 1 0`;
    };
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
      this.emit('layout-change');
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  }

  moveLeaf(leaf: Leaf, pane: Pane, index: number): void {
    const from = leaf.pane;
    const fromIdx = from.leaves.indexOf(leaf);
    from.leaves.splice(fromIdx, 1);
    if (from === pane && fromIdx < index) index--;
    leaf.pane = pane;
    pane.leaves.splice(index, 0, leaf);
    pane.contentEl.appendChild(leaf.view.el);
    pane.renderTabs();
    if (from !== pane) {
      if (!from.leaves.length) this.removePane(from);
      else if (from.activeLeaf === leaf) {
        from.activeLeaf = null;
        from.setActive(from.leaves[Math.max(0, fromIdx - 1)]);
      }
    }
    pane.activeLeaf = null;
    this.setActiveLeaf(leaf, true);
    this.emit('layout-change');
  }

  setActiveLeaf(leaf: Leaf, focus = false): void {
    leaf.pane.setActive(leaf);
    for (const p of this.panes) p.el.classList.toggle('is-active', p === leaf.pane);
    const changed = this.activeLeaf !== leaf;
    this.activeLeaf = leaf;
    if (focus) leaf.view?.focus();
    if (changed) {
      this.emit('active-leaf-change', leaf);
      this.emit('layout-change');
    }
  }

  getActiveFile(): TFile | null {
    return this.activeLeaf?.view?.file ?? null;
  }

  private targetLeaf(opts: OpenOptions): Leaf {
    if (opts.split && this.activeLeaf) {
      const pane = this.addPane(this.panes.indexOf(this.activeLeaf.pane) + 1);
      return pane.addLeaf();
    }
    const pane = this.activeLeaf?.pane ?? this.panes[0] ?? this.addPane();
    if (opts.newTab || !this.activeLeaf || this.activeLeaf.pinned) {
      const idx = this.activeLeaf ? pane.leaves.indexOf(this.activeLeaf) + 1 : pane.leaves.length;
      return pane.addLeaf(idx);
    }
    return this.activeLeaf;
  }

  async openFile(path: string, opts: OpenOptions = {}): Promise<Leaf | null> {
    const file = app.vault.getFile(path);
    if (!file) {
      notice(`Can't find "${path}"`);
      return null;
    }
    const leaf = this.targetLeaf(opts);
    await leaf.open({ type: this.viewTypeFor(file), file: file.path, state: { subpath: opts.subpath, line: opts.line, mode: opts.mode } }, opts);
    this.setActiveLeaf(leaf, opts.focus !== false);
    return leaf;
  }

  /** Open a link like "Note#Heading", creating the note if it doesn't exist. */
  async openLinkText(linktext: string, sourcePath: string, opts: OpenOptions = {}): Promise<void> {
    const { link, subpath } = parseLinkText(linktext);
    let file = app.vault.resolveLink(link, sourcePath);
    if (!file && !link && subpath) file = app.vault.getFile(sourcePath) ?? null;
    if (!file) {
      if (!link) return;
      const folder = app.notes.newNoteFolder(sourcePath);
      const path = link.includes('/') ? `${link.replace(/\.md$/, '')}.md` : app.vault.availablePath(folder, link.replace(/\.md$/, ''), 'md');
      try {
        file = await app.vault.create(path, '');
      } catch (e) {
        notice(String(e));
        return;
      }
    }
    await this.openFile(file.path, { ...opts, subpath: subpath || undefined });
  }

  async openView(type: string, state: Record<string, any> = {}, opts: OpenOptions & { reveal?: boolean } = {}): Promise<Leaf> {
    if (opts.reveal !== false) {
      const existing = this.leavesOfType(type)[0];
      if (existing && !opts.newTab) {
        this.setActiveLeaf(existing, true);
        return existing;
      }
    }
    const leaf = this.targetLeaf({ newTab: opts.newTab ?? true, split: opts.split });
    await leaf.open({ type, state }, opts);
    this.setActiveLeaf(leaf, true);
    return leaf;
  }

  async splitLeaf(leaf: Leaf): Promise<void> {
    const pane = this.addPane(this.panes.indexOf(leaf.pane) + 1);
    const nl = pane.addLeaf();
    await nl.open(leaf.view.getState(), {}, false);
    this.setActiveLeaf(nl, true);
  }

  addRecent(path: string): void {
    this.recent = [path, ...this.recent.filter((p) => p !== path)].slice(0, 30);
  }

  revealFile(path: string): void {
    this.emit('reveal-file', path);
  }

  searchFor(query: string): void {
    this.emit('search', query);
  }

  // ------------------------------------------------------------ persistence

  serialize(): unknown {
    return {
      panes: this.panes.map((p) => ({
        leaves: p.leaves.map((l) => ({ ...l.view?.getState(), pinned: l.pinned || undefined })),
        active: p.activeLeaf ? p.leaves.indexOf(p.activeLeaf) : 0,
        flex: p.el.style.flex || undefined,
      })),
      activePane: this.activeLeaf ? this.panes.indexOf(this.activeLeaf.pane) : 0,
      recent: this.recent,
    };
  }

  async restore(data: any): Promise<void> {
    this.recent = Array.isArray(data?.recent) ? data.recent.filter((p: string) => app.vault.getFile(p)) : [];
    const panes: any[] = Array.isArray(data?.panes) && data.panes.length ? data.panes : [{ leaves: [{ type: 'empty' }], active: 0 }];
    for (const pd of panes) {
      const pane = this.addPane();
      if (pd.flex) pane.el.style.flex = pd.flex;
      const leaves = (pd.leaves ?? []).filter((s: ViewState) => !s.file || app.vault.getFile(s.file));
      if (!leaves.length) leaves.push({ type: 'empty' });
      for (const s of leaves) {
        const leaf = pane.addLeaf();
        leaf.pinned = !!s.pinned;
        await leaf.open({ type: s.type, file: s.file, state: s.state }, {}, false);
      }
      pane.setActive(pane.leaves[Math.min(pd.active ?? 0, pane.leaves.length - 1)]);
    }
    const ap = this.panes[Math.min(data?.activePane ?? 0, this.panes.length - 1)];
    if (ap.activeLeaf) this.setActiveLeaf(ap.activeLeaf);
  }

  // ------------------------------------------------------------ vault events

  bindVault(): void {
    app.vault.on('rename', (file: TFile, oldPath: string) => {
      for (const l of this.allLeaves()) {
        if (l.view?.file?.path === oldPath) {
          l.view.file = file;
          l.view.onFileRenamed();
        }
      }
      this.recent = this.recent.map((p) => (p === oldPath ? file.path : p));
      this.emit('layout-change');
    });
    app.vault.on('delete', (file: TFile) => {
      for (const l of this.allLeaves()) {
        if (l.view?.file?.path === file.path) void l.open({ type: 'empty' }, {}, false);
      }
      this.recent = this.recent.filter((p) => p !== file.path);
    });
  }
}
