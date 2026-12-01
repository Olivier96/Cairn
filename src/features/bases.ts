import YAML from 'yaml';
import { EditorView, keymap } from '@codemirror/view';
import { EditorState } from '@codemirror/state';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { yaml } from '@codemirror/lang-yaml';
import { syntaxHighlighting } from '@codemirror/language';
import { classHighlighter } from '@lezer/highlight';
import { app } from '../app';
import { debounce } from '../core/events';
import type { TFile } from '../core/vault';
import { attachLinkHandlers } from '../core/render';
import { registerCodeBlock, registerEmbed } from '../core/extensions';
import { h, icon } from '../ui/dom';
import { showMenu } from '../ui/menu';
import { notice } from '../ui/modal';
import { Leaf, View, ViewState } from '../ui/workspace';
import { BaseRenderer } from './bases-render';
import { NEW_BASE, ViewSpec } from './bases-query';
import './bases.css';

/**
 * Bases: database-style views over the notes in the vault, defined in YAML
 * (`.base` files, ```base code blocks and ![[x.base]] embeds).
 */

class BasesView extends View {
  readonly type = 'bases';
  private text = '';
  private viewName: string | null = null;
  private renderer: BaseRenderer | null = null;
  private body: HTMLElement;
  private titleEl: HTMLElement;
  private modeBtn: HTMLElement;
  private source: EditorView | null = null;
  private editing = false;
  private unsubs: (() => void)[] = [];
  private save = debounce(() => void this.flush(), 500);

  constructor(leaf: Leaf) {
    super(leaf);
    this.titleEl = h('div', { class: 'view-header-title' });
    this.modeBtn = h('button', { class: 'clickable-icon', title: 'Edit YAML', onclick: () => this.toggleSource() }, icon('Pencil', 16));
    this.body = h('div', { class: 'view-content bases-view-body' });
    this.el.append(h('div', { class: 'view-header' }, this.titleEl, h('div', { class: 'view-actions' }, this.modeBtn)), this.body);
    attachLinkHandlers(this.body, () => this.file?.path ?? '');
    this.unsubs.push(
      app.vault.on('modify', (file: TFile, origin: unknown) => {
        if (origin === this || file.path !== this.file?.path) return;
        void app.vault.read(file.path).then((t) => {
          if (t === this.text) return;
          this.text = t;
          if (this.source) this.source.dispatch({ changes: { from: 0, to: this.source.state.doc.length, insert: t } });
          this.renderer?.setText(t);
        });
      }),
    );
  }

  getTitle(): string {
    return this.file?.basename ?? 'Base';
  }

  getIcon(): string {
    return 'Rows3';
  }

  getState(): ViewState {
    return { type: this.type, file: this.file?.path, state: this.viewName ? { view: this.viewName } : {} };
  }

  canShow(state: ViewState): boolean {
    return state.type === this.type && state.file === this.file?.path;
  }

  async setState(state: ViewState): Promise<void> {
    const file = state.file ? app.vault.getFile(state.file) : null;
    if (!file) return;
    if (state.state?.view) this.viewName = String(state.state.view);
    if (file.path === this.file?.path && this.renderer) {
      if (this.viewName) this.renderer.selectView(Math.max(0, this.renderer.config?.views.findIndex((v) => v.name === this.viewName) ?? 0));
      return;
    }
    this.file = file;
    this.text = await app.vault.read(file.path);
    this.titleEl.textContent = file.path.replace(/\.base$/, '');
    this.mount();
  }

  private mount(): void {
    this.renderer?.destroy();
    this.body.replaceChildren();
    const host = h('div', { class: 'bases-host' });
    this.body.appendChild(host);
    this.renderer = new BaseRenderer(host, this.text, {
      thisPath: null,
      viewName: this.viewName,
      compact: false,
      editable: true,
      onViewChange: (name) => {
        this.viewName = name;
        app.workspace.emit('layout-change');
      },
      toolbarExtras: (bar, current) => this.toolbarExtras(bar, current),
    });
  }

  private toolbarExtras(bar: HTMLElement, current: ViewSpec): void {
    bar.appendChild(
      h('button', { class: 'clickable-icon', title: 'View options', onclick: (e: MouseEvent) => showMenu(e, [
        { title: 'New table view', icon: 'Rows3', onClick: () => void this.addView('table') },
        { title: 'New cards view', icon: 'LayoutDashboard', onClick: () => void this.addView('cards') },
        { title: 'New list view', icon: 'List', onClick: () => void this.addView('list') },
        'separator',
        { title: 'Show as table', checked: current.type === 'table', onClick: () => void this.setLayout('table') },
        { title: 'Show as cards', checked: current.type === 'cards', onClick: () => void this.setLayout('cards') },
        { title: 'Show as list', checked: current.type === 'list', onClick: () => void this.setLayout('list') },
        'separator',
        { title: 'Edit YAML', icon: 'Pencil', onClick: () => this.toggleSource() },
      ]) }, icon('Ellipsis', 16)),
    );
  }

  /** Edit the YAML document in place, keeping comments and formatting. */
  private async editYaml(fn: (doc: YAML.Document.Parsed) => void): Promise<void> {
    const doc = YAML.parseDocument(this.text || '{}');
    if (doc.errors.length) {
      notice('Fix the YAML errors in this base first.');
      return;
    }
    fn(doc);
    this.text = doc.toString();
    await this.flush(true);
    this.renderer?.setText(this.text);
  }

  private async addView(type: ViewSpec['type']): Promise<void> {
    const count = this.renderer?.config?.views.length ?? 0;
    const name = `${type[0].toUpperCase()}${type.slice(1)} ${count + 1}`;
    await this.editYaml((doc) => {
      if (!doc.has('views')) doc.set('views', doc.createNode([]));
      const views = doc.get('views') as YAML.YAMLSeq;
      views.add(doc.createNode({ type, name, order: ['file.name'] }));
    });
    this.viewName = name;
    this.renderer?.selectView(count);
  }

  private async setLayout(type: ViewSpec['type']): Promise<void> {
    const i = this.renderer?.current ?? 0;
    await this.editYaml((doc) => {
      const views = doc.get('views') as YAML.YAMLSeq | undefined;
      const v = views?.items[i] as YAML.YAMLMap | undefined;
      if (v) v.set('type', type);
      else doc.set('views', doc.createNode([{ type, name: 'Table', order: ['file.name'] }]));
    });
  }

  private toggleSource(): void {
    this.editing = !this.editing;
    this.modeBtn.replaceChildren(icon(this.editing ? 'Rows3' : 'Pencil', 16));
    this.modeBtn.title = this.editing ? 'Show results' : 'Edit YAML';
    if (this.editing) {
      const host = h('div', { class: 'bases-source' });
      this.body.replaceChildren(host);
      this.source = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: this.text,
          extensions: [
            history(),
            keymap.of([indentWithTab, ...historyKeymap, ...defaultKeymap]),
            yaml(),
            syntaxHighlighting(classHighlighter),
            EditorView.lineWrapping,
            EditorView.updateListener.of((u) => {
              if (u.docChanged) {
                this.text = u.state.doc.toString();
                this.save();
              }
            }),
          ],
        }),
      });
      this.source.focus();
    } else {
      void this.flush();
      this.source?.destroy();
      this.source = null;
      this.mount();
    }
  }

  private async flush(force = false): Promise<void> {
    this.save.cancel();
    if (!this.file) return;
    if (!force && (await app.vault.read(this.file.path)) === this.text) return;
    await app.vault.write(this.file.path, this.text, this);
  }

  onFileRenamed(): void {
    if (this.file) this.titleEl.textContent = this.file.path.replace(/\.base$/, '');
    this.leaf.updateHeader();
  }

  focus(): void {
    this.source?.focus();
  }

  onClose(): void {
    void this.flush();
    this.source?.destroy();
    this.renderer?.destroy();
    this.unsubs.forEach((u) => u());
  }
}

export function registerBases(): void {
  app.workspace.registerView('bases', (leaf) => new BasesView(leaf), ['base']);

  registerCodeBlock('base', (source, el, ctx) => {
    new BaseRenderer(el, source, { thisPath: ctx.sourcePath, compact: true, editable: false });
  });

  registerEmbed('base', async (file, el, opts) => {
    const text = await app.vault.read(file.path);
    const viewName = opts.subpath ? opts.subpath.replace(/^#/, '') : null;
    const header = h('div', { class: 'markdown-embed-title' }, h('a', { class: 'internal-link', 'data-href': file.path, href: '#' }, file.basename + (viewName ? ` › ${viewName}` : '')));
    const host = h('div');
    el.replaceChildren(header, host);
    new BaseRenderer(host, text, { thisPath: opts.sourcePath, viewName, compact: true, editable: false });
  });

  app.commands.add({
    id: 'new-base',
    name: 'Create new base',
    icon: 'Rows3',
    run: async () => {
      const folder = app.notes.newNoteFolder();
      if (folder && !app.vault.isFolder(folder)) await app.vault.createFolder(folder);
      const path = app.vault.availablePath(folder, 'Untitled', 'base');
      await app.vault.create(path, NEW_BASE);
      await app.workspace.openFile(path, { newTab: true });
    },
  });
}
