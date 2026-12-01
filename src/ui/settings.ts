import { app } from '../app';
import { saveSettings, Settings } from '../core/settings';
import { h } from './dom';
import { Modal } from './modal';

type Section = { title: string; build: (el: HTMLElement) => void };

export function applyAppearance(s: Settings): void {
  const body = document.body;
  const dark = s.theme === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : s.theme === 'dark';
  body.classList.toggle('theme-dark', dark);
  body.classList.toggle('theme-light', !dark);
  const root = document.documentElement;
  root.style.setProperty('--accent', s.accent);
  root.style.setProperty('--font-text-size', `${s.fontSize}px`);
  if (s.editorFont) root.style.setProperty('--font-text', s.editorFont);
  else root.style.removeProperty('--font-text');
}

export class SettingsModal extends Modal {
  private nav: HTMLElement;
  private body: HTMLElement;
  private sections: Section[];
  constructor(private imported: string[]) {
    super('', 'settings-modal');
    this.nav = h('div', { class: 'settings-nav' });
    this.body = h('div', { class: 'settings-body' });
    this.content.append(this.nav, this.body);
    this.sections = [
      { title: 'Appearance', build: (el) => this.appearance(el) },
      { title: 'Editor', build: (el) => this.editor(el) },
      { title: 'Files & links', build: (el) => this.files(el) },
      { title: 'Daily notes', build: (el) => this.daily(el) },
      { title: 'Templates', build: (el) => this.templates(el) },
      { title: 'Tasks', build: (el) => this.tasks(el) },
      { title: 'Hotkeys', build: (el) => this.hotkeys(el) },
      { title: 'About', build: (el) => this.about(el) },
    ];
    this.sections.forEach((s, i) => {
      const btn = h('button', { class: 'settings-nav-item', onclick: () => this.show(i) }, s.title);
      this.nav.appendChild(btn);
    });
    this.show(0);
  }

  private show(i: number): void {
    this.nav.querySelectorAll('.settings-nav-item').forEach((b, j) => b.classList.toggle('is-active', i === j));
    this.body.replaceChildren(h('h2', null, this.sections[i].title));
    this.sections[i].build(this.body);
  }

  private save(): void {
    void saveSettings(app.vault, app.settings);
    applyAppearance(app.settings);
    app.emit('settings-changed');
  }

  private row(el: HTMLElement, name: string, desc: string, control: HTMLElement): void {
    el.appendChild(h('div', { class: 'setting-item' }, h('div', { class: 'setting-info' }, h('div', { class: 'setting-name' }, name), desc ? h('div', { class: 'setting-desc' }, desc) : null), h('div', { class: 'setting-control' }, control)));
  }

  private toggle(get: () => boolean, set: (v: boolean) => void): HTMLElement {
    const el = h('div', { class: `toggle${get() ? ' is-on' : ''}`, role: 'switch', tabindex: '0' });
    const flip = () => {
      set(!get());
      el.classList.toggle('is-on', get());
      this.save();
    };
    el.addEventListener('click', flip);
    el.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        flip();
      }
    });
    return el;
  }

  private text(get: () => string, set: (v: string) => void, placeholder = ''): HTMLElement {
    const input = h('input', { type: 'text', class: 'text-input', value: get(), placeholder });
    input.addEventListener('change', () => {
      set(input.value.trim());
      this.save();
    });
    return input;
  }

  private select<T extends string>(get: () => T, set: (v: T) => void, options: [T, string][]): HTMLElement {
    const sel = h('select', { class: 'dropdown' }, ...options.map(([v, label]) => h('option', { value: v, selected: get() === v }, label)));
    sel.addEventListener('change', () => {
      set(sel.value as T);
      this.save();
    });
    return sel;
  }

  private appearance(el: HTMLElement): void {
    const s = app.settings;
    this.row(el, 'Theme', '', this.select(() => s.theme, (v) => (s.theme = v), [['dark', 'Dark'], ['light', 'Light'], ['system', 'Match system']]));
    const color = h('input', { type: 'color', value: s.accent });
    color.addEventListener('input', () => {
      s.accent = color.value;
      applyAppearance(s);
    });
    color.addEventListener('change', () => this.save());
    this.row(el, 'Accent color', 'Used for links, buttons and highlights.', color);
    const size = h('input', { type: 'range', min: '12', max: '24', step: '1', value: String(s.fontSize) });
    const sizeLabel = h('span', { class: 'range-value' }, `${s.fontSize}px`);
    size.addEventListener('input', () => {
      s.fontSize = Number(size.value);
      sizeLabel.textContent = `${s.fontSize}px`;
      applyAppearance(s);
    });
    size.addEventListener('change', () => this.save());
    this.row(el, 'Font size', '', h('div', { class: 'range-wrap' }, size, sizeLabel));
    this.row(el, 'Text font', 'Any font installed on this computer, e.g. "Georgia". Leave empty for the default.', this.text(() => s.editorFont, (v) => (s.editorFont = v), 'Default'));
    this.row(el, 'Readable line length', 'Limit the width of notes so long lines are easier to read.', this.toggle(() => s.readableLineWidth, (v) => (s.readableLineWidth = v)));
    this.row(el, 'Show inline title', 'Show the file name as an editable title at the top of each note.', this.toggle(() => s.showInlineTitle, (v) => (s.showInlineTitle = v)));
  }

  private editor(el: HTMLElement): void {
    const s = app.settings;
    this.row(el, 'Default view for new tabs', '', this.select(() => s.defaultMode, (v) => (s.defaultMode = v), [['live', 'Live Preview'], ['source', 'Source mode'], ['reading', 'Reading view']]));
    this.row(el, 'Spellcheck', 'Takes effect for newly opened notes.', this.toggle(() => s.spellcheck, (v) => (s.spellcheck = v)));
    this.row(el, 'Strict line breaks', 'When on, a single line break is ignored in reading view (standard Markdown).', this.toggle(() => s.strictLineBreaks, (v) => (s.strictLineBreaks = v)));
  }

  private files(el: HTMLElement): void {
    const s = app.settings;
    this.row(el, 'Default location for new notes', '', this.select(() => s.newFileLocation, (v) => (s.newFileLocation = v), [['root', 'Vault folder'], ['current', 'Same folder as current file'], ['folder', 'In the folder specified below']]));
    this.row(el, 'Folder for new notes', '', this.text(() => s.newFileFolder, (v) => (s.newFileFolder = v), 'e.g. Inbox'));
    this.row(el, 'Attachment folder', '"/" = vault root, "./" = same folder as the note, "./assets" = subfolder of the note, or a folder path.', this.text(() => s.attachmentFolder, (v) => (s.attachmentFolder = v || '/'), '/'));
    this.row(el, 'Use [[Wikilinks]]', 'Turn off to insert standard Markdown links instead.', this.toggle(() => !s.useMarkdownLinks, (v) => (s.useMarkdownLinks = !v)));
    this.row(el, 'Confirm file deletion', 'Deleted files always go to the vault\'s .trash folder.', this.toggle(() => s.confirmDelete, (v) => (s.confirmDelete = v)));
  }

  private daily(el: HTMLElement): void {
    const s = app.settings.dailyNotes;
    this.row(el, 'Date format', 'Moment-style tokens, e.g. YYYY-MM-DD or dddd, MMMM Do YYYY.', this.text(() => s.format, (v) => (s.format = v || 'YYYY-MM-DD'), 'YYYY-MM-DD'));
    this.row(el, 'New file location', 'Folder for daily notes.', this.text(() => s.folder, (v) => (s.folder = v), 'Vault root'));
    this.row(el, 'Template file location', 'Path of a note to use as the template.', this.text(() => s.template, (v) => (s.template = v), 'e.g. Templates/Daily'));
  }

  private templates(el: HTMLElement): void {
    const s = app.settings.templates;
    this.row(el, 'Template folder location', 'Notes in this folder show up in "Insert template".', this.text(() => s.folder, (v) => (s.folder = v), 'e.g. Templates'));
    this.row(el, 'Date format', 'Used for {{date}}.', this.text(() => s.dateFormat, (v) => (s.dateFormat = v || 'YYYY-MM-DD'), 'YYYY-MM-DD'));
    this.row(el, 'Time format', 'Used for {{time}}.', this.text(() => s.timeFormat, (v) => (s.timeFormat = v || 'HH:mm'), 'HH:mm'));
  }

  private tasks(el: HTMLElement): void {
    app.emit('settings-tasks', el, (name: string, desc: string, control: HTMLElement) => this.row(el, name, desc, control));
  }

  private hotkeys(el: HTMLElement): void {
    const list = h('div', { class: 'hotkey-list' });
    for (const c of [...app.commands.commands.values()].sort((a, b) => a.name.localeCompare(b.name))) {
      list.appendChild(h('div', { class: 'hotkey-row' }, h('span', null, c.name), h('span', null, ...(c.hotkeys ?? []).map((k) => h('kbd', null, k.replace('Mod', navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'))))));
    }
    el.appendChild(list);
  }

  private about(el: HTMLElement): void {
    el.append(
      h('p', null, `Vault: ${app.vault.name}`),
      h('p', null, app.vault.fs.kind === 'desktop' ? 'Running as a desktop app. All network access is blocked.' : app.vault.fs.kind === 'demo' ? 'Running the demo vault (stored inside this browser).' : 'Running in the browser with direct access to your vault folder. No network access is used.'),
      h('p', null, this.imported.length ? `Imported from your .obsidian folder: ${this.imported.join(', ')}. Cairn never writes to .obsidian; its own settings live in .cairn/.` : 'No .obsidian settings were found in this vault.'),
      h('p', null, `${app.vault.markdownFiles().length} notes, ${app.vault.files.size} files in total.`),
    );
  }
}
