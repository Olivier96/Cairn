import { EditorView } from '@codemirror/view';
import { EditorSelection } from '@codemirror/state';
import { app } from '../app';
import { debounce } from '../core/events';
import type { TFile } from '../core/vault';
import { IMAGE_EXTS } from '../core/vault';
import { sectionRange, splitFrontmatter } from '../core/parse';
import { renderMarkdown, attachLinkHandlers, toggleTaskLine } from '../core/render';
import { createEditor, modeCompartment, pathCompartment, vimCompartment, vimExtension } from '../editor/setup';
import { buildPropertiesEditor, PropertiesHost } from '../editor/properties-editor';
import { livePreview, notePath, vaultVersion } from '../editor/livepreview';
import { h, icon, clear } from '../ui/dom';
import { showMenu, MenuEntry } from '../ui/menu';
import { Leaf, OpenOptions, View, ViewState } from '../ui/workspace';
import { extname } from '../fs/types';

type Mode = 'live' | 'source' | 'reading';

let vaultVersionCounter = 0;

export class MarkdownView extends View {
  readonly type = 'markdown';
  editor: EditorView | null = null;
  mode: Mode = 'live';
  private header: HTMLElement;
  private breadcrumb: HTMLElement;
  private modeBtn: HTMLElement;
  private scroller: HTMLElement;
  private sourceEl: HTMLElement;
  private readingEl: HTMLElement;
  private titleEl: HTMLElement;
  private editorHost: HTMLElement;
  private lastSaved = '';
  private dirty = false;
  private unsubs: (() => void)[] = [];
  private save = debounce(() => void this.flush(), 600);
  private rerenderReading = debounce(() => void this.renderReading(), 250);
  private refreshLinks = debounce(() => {
    if (this.editor) this.editor.dispatch({ effects: vaultVersion.of(++vaultVersionCounter) });
  }, 400);

  constructor(leaf: Leaf) {
    super(leaf);
    this.breadcrumb = h('div', { class: 'view-header-title' });
    this.modeBtn = h('button', { class: 'clickable-icon', onclick: () => this.toggleReading() });
    this.header = h('div', { class: 'view-header' }, this.breadcrumb,
      h('div', { class: 'view-actions' }, this.modeBtn,
        h('button', { class: 'clickable-icon', title: 'More options', onclick: (e: MouseEvent) => this.moreMenu(e) }, icon('Ellipsis', 16))));
    this.titleEl = h('div', { class: 'inline-title', contenteditable: 'true', spellcheck: false });
    this.editorHost = h('div', { class: 'editor-host' });
    this.sourceEl = h('div', { class: 'markdown-source-view mod-cm6' }, this.editorHost);
    this.readingEl = h('div', { class: 'markdown-reading-view markdown-preview-view' });
    this.scroller = h('div', { class: 'view-content markdown-scroller' }, h('div', { class: 'markdown-sizer' }, this.titleEl, this.sourceEl, this.readingEl));
    this.el.append(this.header, this.scroller);
    attachLinkHandlers(this.readingEl, () => this.file?.path ?? '');
    this.editorHost.addEventListener('contextmenu', (e) => this.editorMenu(e));

    this.titleEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        void this.commitTitle().then(() => {
          if (this.mode !== 'reading') {
            this.editor?.focus();
            const body = this.bodyStart();
            this.editor?.dispatch({ selection: { anchor: body } });
          }
        });
      } else if (e.key === 'Escape') {
        this.titleEl.textContent = this.file?.basename ?? '';
        this.titleEl.blur();
      }
    });
    this.titleEl.addEventListener('blur', () => void this.commitTitle());
    this.titleEl.addEventListener('paste', (e) => {
      e.preventDefault();
      const text = e.clipboardData?.getData('text/plain')?.replace(/\n/g, ' ') ?? '';
      document.execCommand('insertText', false, text);
    });

    this.unsubs.push(
      app.vault.on('modify', (file: TFile, origin: unknown) => {
        if (origin === this) return;
        if (file.path === this.file?.path) this.reloadFromVault();
        else this.refreshLinks();
      }),
      app.vault.on('create', () => this.refreshLinks()),
      app.vault.on('delete', () => this.refreshLinks()),
      app.on('focus-title', () => {
        if (app.workspace.activeLeaf === this.leaf) {
          this.titleEl.focus();
          const sel = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(this.titleEl);
          sel?.removeAllRanges();
          sel?.addRange(range);
        }
      }),
      app.on('settings-changed', () => this.applySettings()),
      app.on('properties-redraw', () => {
        if (this.mode === 'reading') this.refreshReadingProperties(true);
      }),
      app.on('vim-write', () => {
        if (app.workspace.activeLeaf === this.leaf) void this.flush();
      }),
    );
    this.applySettings();
  }

  getTitle(): string {
    return this.file?.basename ?? 'Untitled';
  }

  getIcon(): string {
    return 'FileText';
  }

  getState(): ViewState {
    return { type: this.type, file: this.file?.path, state: { mode: this.mode } };
  }

  canShow(state: ViewState): boolean {
    return state.type === this.type && state.file === this.file?.path;
  }

  private applySettings(): void {
    this.scroller.classList.toggle('is-readable', app.settings.readableLineWidth);
    this.titleEl.hidden = !app.settings.showInlineTitle;
    if (this.editor && this.vimOn !== app.settings.vimMode) {
      this.vimOn = app.settings.vimMode;
      this.editor.dispatch({ effects: vimCompartment.reconfigure(vimExtension()) });
    }
  }
  private vimOn = false;

  async setState(state: ViewState, opts: OpenOptions = {}): Promise<void> {
    const path = state.file;
    const file = path ? app.vault.getFile(path) : null;
    if (!file) return;
    const sameFile = this.file?.path === file.path;
    if (!sameFile) {
      await this.flush();
      this.file = file;
      const text = await app.vault.read(file.path);
      this.lastSaved = text;
      this.dirty = false;
      this.mountEditor(text);
      const start = this.bodyStart();
      this.editor?.dispatch({ selection: { anchor: start } });
      this.updateTitle();
    }
    const mode: Mode = opts.mode ?? state.state?.mode ?? (sameFile ? this.mode : app.settings.defaultMode);
    this.setMode(mode);
    const subpath = opts.subpath ?? state.state?.subpath;
    const line = opts.line ?? state.state?.line;
    if (subpath || line != null) setTimeout(() => this.revealLine(line ?? this.lineForSubpath(subpath!)), 30);
  }

  private mountEditor(text: string): void {
    if (this.editor) {
      this.editor.dispatch({
        changes: { from: 0, to: this.editor.state.doc.length, insert: text },
        selection: EditorSelection.cursor(0),
        effects: pathCompartment.reconfigure(notePath.of(this.file!.path)),
      });
      return;
    }
    this.vimOn = app.settings.vimMode;
    this.editor = createEditor(this.editorHost, {
      doc: text,
      path: this.file!.path,
      live: this.mode !== 'source',
      onChange: () => {
        this.dirty = true;
        this.save();
        if (this.mode === 'reading') this.refreshReadingProperties();
        app.emit('editor-change', this);
      },
      onPaste: (e, view) => this.handlePaste(e, view),
      onDrop: (e, view) => this.handleDrop(e, view),
    });
  }

  private bodyStart(): number {
    if (!this.editor) return 0;
    const fm = splitFrontmatter(this.editor.state.doc.toString());
    return Math.min(fm.end, this.editor.state.doc.length);
  }

  setMode(mode: Mode): void {
    const prev = this.mode;
    this.mode = mode;
    const reading = mode === 'reading';
    this.sourceEl.hidden = reading;
    this.readingEl.hidden = !reading;
    this.el.classList.toggle('is-reading', reading);
    this.sourceEl.classList.toggle('is-live-preview', mode === 'live');
    clear(this.modeBtn);
    this.modeBtn.append(icon(reading ? 'Pencil' : 'BookOpen', 16));
    this.modeBtn.title = reading ? 'Edit (Ctrl+E)' : 'Reading view (Ctrl+E)';
    if (this.editor && !reading && (prev === 'source') !== (mode === 'source')) {
      this.editor.dispatch({ effects: modeCompartment.reconfigure(mode === 'live' ? livePreview() : []) });
    }
    if (reading) void this.renderReading();
    this.leaf.pane.workspace.emit('layout-change');
    app.emit('mode-change', this);
  }

  toggleReading(): void {
    if (this.mode === 'reading') this.setMode(app.settings.defaultMode === 'source' ? 'source' : 'live');
    else this.setMode('reading');
    this.focus();
  }

  toggleSource(): void {
    this.setMode(this.mode === 'source' ? 'live' : 'source');
  }

  private async renderReading(): Promise<void> {
    if (this.mode !== 'reading' || !this.file) return;
    const text = this.editor?.state.doc.toString() ?? (await app.vault.read(this.file.path));
    const scroll = this.scroller.scrollTop;
    const holder = h('div');
    await renderMarkdown(text, holder, {
      sourcePath: this.file.path,
      onToggleTask: (line, checked) => this.toggleTask(line, checked),
    });
    this.readingEl.replaceChildren(...holder.childNodes);
    this.readingProps = null;
    this.readingPropsSource = null;
    this.refreshReadingProperties();
    this.scroller.scrollTop = scroll;
  }

  // ------------------------------------------------------------ properties in reading view

  private readingProps: HTMLElement | null = null;
  private readingPropsSource: string | null = null;

  /** The frontmatter block exactly as it stands in the note (no trailing newline). */
  private frontmatterSource(): string | null {
    const text = this.editor?.state.doc.toString() ?? '';
    const fm = splitFrontmatter(text);
    return fm.end ? text.slice(0, fm.end).replace(/\r?\n$/, '') : null;
  }

  /** Editable properties at the top of reading view; edits go into the note like in Live Preview. */
  private readingHost: PropertiesHost = {
    id: this,
    replace: (_dom, source, next) => {
      const ed = this.editor;
      if (!ed || ed.state.sliceDoc(0, source.length) !== source) return false;
      ed.dispatch({ changes: { from: 0, to: source.length, insert: next }, userEvent: 'input.properties' });
      return true;
    },
    editSource: (_dom, key) => {
      this.setMode(app.settings.defaultMode === 'source' ? 'source' : 'live');
      const ed = this.editor;
      if (!ed) return;
      const doc = ed.state.doc;
      let target = doc.line(Math.min(2, doc.lines));
      for (let n = 2; key && n <= doc.lines; n++) {
        const l = doc.line(n);
        if (/^(---|\.\.\.)\s*$/.test(l.text)) break;
        if (l.text.startsWith(`${key}:`) || l.text.startsWith(`"${key}":`) || l.text.startsWith(`'${key}':`)) {
          target = l;
          break;
        }
      }
      ed.focus();
      ed.dispatch({ selection: { anchor: target.to }, effects: EditorView.scrollIntoView(target.from, { y: 'center' }) });
    },
  };

  /** Root to look for the reading-view properties block in (for "Add file property"). */
  get readingRoot(): HTMLElement {
    return this.readingEl;
  }

  refreshReadingProperties(force = false): void {
    if (this.mode !== 'reading' || !this.file) return;
    const source = this.frontmatterSource();
    if (!force && source === this.readingPropsSource && (source == null || this.readingProps?.isConnected)) return;
    this.readingPropsSource = source;
    const next = source != null ? buildPropertiesEditor(this.readingHost, source, this.file.path) : null;
    next?.classList.add('reading-properties');
    if (this.readingProps?.isConnected) {
      if (next) this.readingProps.replaceWith(next);
      else this.readingProps.remove();
    } else if (next) this.readingEl.prepend(next);
    this.readingProps = next;
  }

  private toggleTask(line: number, checked: boolean): void {
    if (!this.editor || !this.file) {
      if (this.file) void toggleTaskLine(this.file.path, line, checked);
      return;
    }
    const l = this.editor.state.doc.line(line + 1);
    const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)\]/.exec(l.text);
    if (!m) return;
    const at = l.from + m[1].length;
    this.editor.dispatch({ changes: { from: at, to: at + 1, insert: checked ? 'x' : ' ' } });
  }

  private lineForSubpath(subpath: string): number {
    if (!this.file) return 0;
    const meta = app.vault.meta.get(this.file.path);
    const text = this.editor?.state.doc.toString() ?? '';
    const range = meta ? sectionRange(text, meta, subpath) : null;
    return range ? (subpath.startsWith('#^') ? Math.max(0, range.end - 1) : range.start) : 0;
  }

  revealLine(line: number): void {
    if (this.mode === 'reading') {
      const els = [...this.readingEl.querySelectorAll<HTMLElement>('[data-line]')];
      const fm = app.vault.meta.get(this.file?.path ?? '')?.fmLines ?? 0;
      const target = els.find((el) => Number(el.dataset.line) + fm >= line) ?? els[els.length - 1];
      target?.scrollIntoView({ block: 'center' });
      target?.classList.add('is-flashing');
      setTimeout(() => target?.classList.remove('is-flashing'), 1200);
      return;
    }
    if (!this.editor) return;
    const doc = this.editor.state.doc;
    const l = doc.line(Math.min(Math.max(1, line + 1), doc.lines));
    this.editor.dispatch({ selection: { anchor: l.from }, effects: EditorView.scrollIntoView(l.from, { y: 'center' }) });
    this.editor.focus();
  }

  private reloadFromVault(): void {
    if (!this.file || !this.editor) return;
    const text = app.vault.content.get(this.file.path);
    if (text == null) return;
    const current = this.editor.state.doc.toString();
    if (text === current) {
      this.lastSaved = text;
      return;
    }
    // Keep the cursor roughly where it was.
    const sel = this.editor.state.selection.main;
    this.save.cancel();
    this.dirty = false;
    this.lastSaved = text;
    this.editor.dispatch({
      changes: { from: 0, to: this.editor.state.doc.length, insert: text },
      selection: EditorSelection.cursor(Math.min(sel.head, text.length)),
    });
    this.dirty = false;
    this.save.cancel();
    if (this.mode === 'reading') this.rerenderReading();
  }

  async flush(): Promise<void> {
    this.save.cancel();
    if (!this.editor || !this.file || !this.dirty) return;
    const text = this.editor.state.doc.toString();
    this.dirty = false;
    if (text === this.lastSaved) return;
    this.lastSaved = text;
    try {
      await app.vault.write(this.file.path, text, this);
    } catch (e) {
      this.dirty = true;
      console.error('[cairn] save failed', e);
      app.emit('save-error', this.file.path, e);
    }
  }

  private updateTitle(): void {
    if (!this.file) return;
    if (document.activeElement !== this.titleEl) this.titleEl.textContent = this.file.basename;
    clear(this.breadcrumb);
    const parts = this.file.parent ? this.file.parent.split('/') : [];
    for (const p of parts) this.breadcrumb.append(h('span', { class: 'crumb' }, p), h('span', { class: 'crumb-sep' }, '/'));
    this.breadcrumb.append(h('span', { class: 'crumb crumb-current' }, this.file.basename));
    this.leaf.updateHeader();
  }

  private async commitTitle(): Promise<void> {
    if (!this.file) return;
    const name = (this.titleEl.textContent ?? '').trim();
    if (!name || name === this.file.basename) {
      this.titleEl.textContent = this.file.basename;
      return;
    }
    await this.flush();
    const ok = await app.notes.renameTo(this.file.path, name);
    if (!ok) this.titleEl.textContent = this.file.basename;
  }

  onFileRenamed(): void {
    if (this.editor && this.file) this.editor.dispatch({ effects: pathCompartment.reconfigure(notePath.of(this.file.path)) });
    this.updateTitle();
  }

  private handlePaste(e: ClipboardEvent, view: EditorView): boolean {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length || !this.file) return false;
    e.preventDefault();
    void this.insertFiles(files, view, view.state.selection.main.head);
    return true;
  }

  private handleDrop(e: DragEvent, view: EditorView): boolean {
    const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }) ?? view.state.selection.main.head;
    const vaultPath = e.dataTransfer?.getData('text/cairn-file');
    if (vaultPath) {
      const f = app.vault.getFile(vaultPath);
      if (!f || !this.file) return false;
      e.preventDefault();
      const link = app.notes.linkTo(f, this.file.path, IMAGE_EXTS.has(f.ext));
      view.dispatch({ changes: { from: pos, insert: link }, selection: { anchor: pos + link.length } });
      view.focus();
      return true;
    }
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.length || !this.file) return false;
    e.preventDefault();
    void this.insertFiles(files, view, pos);
    return true;
  }

  private async insertFiles(files: File[], view: EditorView, pos: number): Promise<void> {
    const links: string[] = [];
    for (const f of files) {
      const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
      const ext = extname(f.name) || (f.type.split('/')[1] ?? 'png');
      const name = f.name && f.name !== 'image.png' ? f.name : `Pasted image ${stamp}.${ext}`;
      const saved = await app.notes.saveAttachment(new Uint8Array(await f.arrayBuffer()), name, this.file!.path);
      links.push(app.notes.linkTo(saved, this.file!.path, true));
    }
    const insert = links.join('\n');
    view.dispatch({ changes: { from: pos, insert }, selection: { anchor: pos + insert.length } });
  }

  /** Right-click menu in the editor. Features add items via app.on('editor-menu', (entries, view) => …). */
  private editorMenu(e: MouseEvent): void {
    const ed = this.editor;
    if (!ed || !this.file) return;
    const pos = ed.posAtCoords({ x: e.clientX, y: e.clientY });
    const sel = ed.state.selection.main;
    if (pos != null && (sel.empty || pos < sel.from || pos > sel.to)) ed.dispatch({ selection: { anchor: pos } });
    const run = (key: string) => () => {
      ed.focus();
      const binding = { 'bold': '**', 'italic': '*', 'strike': '~~', 'highlight': '==', 'code': '`', 'math': '$', 'comment': '%%' }[key]!;
      const r = ed.state.selection.main;
      const text = ed.state.sliceDoc(r.from, r.to);
      ed.dispatch({ changes: { from: r.from, to: r.to, insert: binding + text + binding }, selection: { anchor: r.from + binding.length, head: r.to + binding.length } });
    };
    const hasSel = !ed.state.selection.main.empty;
    const entries: MenuEntry[] = [
      { title: 'Cut', icon: 'Copy', disabled: !hasSel, onClick: () => { ed.focus(); document.execCommand('cut'); } },
      { title: 'Copy', icon: 'Copy', disabled: !hasSel, onClick: () => { ed.focus(); document.execCommand('copy'); } },
      'separator',
      {
        title: 'Format',
        icon: 'Type',
        submenu: [
          { title: 'Bold', onClick: run('bold') },
          { title: 'Italic', onClick: run('italic') },
          { title: 'Strikethrough', onClick: run('strike') },
          { title: 'Highlight', onClick: run('highlight') },
          { title: 'Code', onClick: run('code') },
          { title: 'Math', onClick: run('math') },
          { title: 'Comment', onClick: run('comment') },
        ],
      },
      { title: 'Insert link', icon: 'Link', onClick: () => { ed.focus(); const r = ed.state.selection.main; const t = ed.state.sliceDoc(r.from, r.to); ed.dispatch({ changes: { from: r.from, to: r.to, insert: `[[${t}]]` }, selection: { anchor: r.from + 2, head: r.from + 2 + t.length } }); } },
      { title: 'Toggle checkbox', icon: 'SquareCheck', onClick: () => { const l = ed.state.doc.lineAt(ed.state.selection.main.head); const m = /^(\s*(?:[-*+]|\d+[.)])\s+\[)(.)\]/.exec(l.text); if (m) ed.dispatch({ changes: { from: l.from + m[1].length, to: l.from + m[1].length + 1, insert: m[2] === ' ' ? 'x' : ' ' } }); else { const ind = /^\s*/.exec(l.text)![0]; ed.dispatch({ changes: { from: l.from + ind.length, insert: '- [ ] ' } }); } } },
    ];
    app.emit('editor-menu', entries, this);
    showMenu(e, entries);
  }

  private moreMenu(e: MouseEvent): void {
    if (!this.file) return;
    const file = this.file;
    showMenu(e, [
      { title: this.mode === 'source' ? 'Live Preview' : 'Source mode', icon: 'Text', onClick: () => this.toggleSource() },
      { title: this.mode === 'reading' ? 'Edit' : 'Reading view', icon: this.mode === 'reading' ? 'Pencil' : 'BookOpen', onClick: () => this.toggleReading() },
      'separator',
      { title: 'Open to the right', icon: 'Columns2', onClick: () => void app.workspace.splitLeaf(this.leaf) },
      { title: 'Open local graph', icon: 'Waypoints', onClick: () => void app.workspace.openView('graph', { local: file.path }, { newTab: true, reveal: false }) },
      { title: 'Rename…', icon: 'Pencil', onClick: () => void app.notes.rename(file.path) },
      { title: 'Move file to…', icon: 'FolderInput', onClick: () => void app.notes.promptMove(file.path) },
      ...this.extraFileMenu(),
      { title: 'Bookmark', icon: 'Bookmark', onClick: () => app.emit('bookmark', { type: 'file', path: file.path }) },
      { title: 'Reveal in navigation', icon: 'FolderOpen', onClick: () => app.workspace.revealFile(file.path) },
      { title: 'Copy path', icon: 'Copy', onClick: () => void navigator.clipboard?.writeText(file.path) },
      'separator',
      { title: 'Delete file', icon: 'Trash2', danger: true, onClick: () => void app.notes.delete(file.path) },
    ]);
  }

  onShow(): void {
    if (this.mode === 'reading') this.rerenderReading();
    requestAnimationFrame(() => this.editor?.requestMeasure());
  }

  onHide(): void {
    void this.flush();
  }

  focus(): void {
    if (this.mode !== 'reading') {
      if (this.titleEl.textContent === 'Untitled' && document.activeElement === this.titleEl) return;
      this.editor?.focus();
    }
  }

  onClose(): void {
    void this.flush();
    this.unsubs.forEach((u) => u());
    this.editor?.destroy();
    this.editor = null;
  }

  /** Items other features add to the note's "more options" menu (app.on('file-menu', (entries, view) => …)). */
  private extraFileMenu(): MenuEntry[] {
    const entries: MenuEntry[] = [];
    app.emit('file-menu', entries, this);
    return entries;
  }

  /** Word and character counts for the status bar. */
  stats(): { words: number; chars: number } {
    const text = this.editor?.state.doc.toString() ?? '';
    const sel = this.editor?.state.selection.main;
    const body = sel && !sel.empty ? text.slice(sel.from, sel.to) : text.slice(splitFrontmatter(text).end);
    const words = (body.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
    return { words, chars: body.length };
  }
}
