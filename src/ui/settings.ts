import { app } from '../app';
import { saveSettings, Settings } from '../core/settings';
import { h } from './dom';
import { Modal } from './modal';
import { runNetworkCheck } from './netcheck';
import { renderSnippetSettings } from '../features/snippets';

type Section = { title: string; build: (el: HTMLElement) => void };

export function applyAppearance(s: Settings): void {
  const body = document.body;
  const dark = s.theme === 'system' ? window.matchMedia('(prefers-color-scheme: dark)').matches : s.theme === 'dark';
  body.classList.toggle('theme-dark', dark);
  body.classList.toggle('theme-light', !dark);
  const root = document.documentElement;
  root.style.setProperty('--accent', s.accent);
  root.style.setProperty('--font-text-size', `${s.fontSize}px`);
  if (s.editorFont) root.style.setProperty('--cairn-font-text', s.editorFont);
  else root.style.removeProperty('--cairn-font-text');
  syncWindowBackground();
}

/** In the desktop app, give the window the page's background colour (it shows while resizing or repainting). */
let sentBackground = '';
function syncWindowBackground(): void {
  const native = window.cairnNative;
  if (!native?.setBackground) return;
  const m = getComputedStyle(document.body).backgroundColor.match(/\d+(\.\d+)?/g);
  if (!m || m.length < 3 || (m.length > 3 && Number(m[3]) === 0)) return;
  const hex = `#${m.slice(0, 3).map((v) => Math.round(Number(v)).toString(16).padStart(2, '0')).join('')}`;
  if (hex === sentBackground) return;
  sentBackground = hex;
  native.setBackground(hex);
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
      { title: 'Timeline', build: (el) => this.timeline(el) },
      { title: 'File recovery', build: (el) => this.recovery(el) },
      { title: 'Hotkeys', build: (el) => this.hotkeys(el) },
      { title: 'Privacy', build: (el) => this.privacy(el) },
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
    this.graphics(el);
    const snippets = h('div', { class: 'snippet-settings' });
    el.appendChild(snippets);
    void renderSnippetSettings(snippets, (name, desc, control) => this.row(snippets, name, desc, control));
  }

  /** Desktop app only: let the graphics card draw the window, or not (some drivers make it flash black). */
  private graphics(el: HTMLElement): void {
    const native = window.cairnNative;
    if (!native?.graphics || !native.setGraphics) return;
    const slot = h('div', { class: 'graphics-setting' });
    el.appendChild(slot);
    void native.graphics().then((g) => {
      let wanted = g.wanted;
      const sw = h('div', { class: `toggle${wanted ? ' is-on' : ''}`, role: 'switch', tabindex: '0', 'aria-label': 'Hardware acceleration' });
      const restart = h('button', { class: 'btn btn-small mod-cta graphics-restart', onclick: () => native.relaunch?.() }, 'Restart Cairn');
      const state = h('div', { class: 'setting-desc graphics-state' });
      const show = () => {
        sw.classList.toggle('is-on', wanted);
        sw.setAttribute('aria-checked', String(wanted));
        const pending = wanted !== g.active;
        restart.hidden = !pending || !native.relaunch;
        state.textContent = pending
          ? `Restart Cairn to turn it ${wanted ? 'on' : 'off'}.`
          : `Right now: ${!g.active ? 'off, the processor draws the window' : g.card ? 'on, the graphics card draws the window' : "on, but this computer's graphics driver can't be used, so the processor draws the window"}.` +
            (g.crashes ? ` The graphics process has crashed ${g.crashes === 1 ? 'once' : `${g.crashes} times`} since Cairn started.` : '');
      };
      const flip = () => {
        wanted = !wanted;
        show();
        void native.setGraphics!(wanted);
      };
      sw.addEventListener('click', flip);
      sw.addEventListener('keydown', (e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          flip();
        }
      });
      show();
      this.row(slot, 'Hardware acceleration', 'Uses the graphics card to draw the window. Turn it off if the window flickers or flashes black: some graphics drivers, docks and very large screens lose the picture between frames. Applies to this computer, after a restart.', h('div', { class: 'graphics-control' }, restart, sw));
      slot.querySelector('.setting-info')?.appendChild(state);
    }, () => slot.remove());
  }

  private editor(el: HTMLElement): void {
    const s = app.settings;
    this.row(el, 'Default view for new tabs', '', this.select(() => s.defaultMode, (v) => (s.defaultMode = v), [['live', 'Live Preview'], ['source', 'Source mode'], ['reading', 'Reading view']]));
    if (app.vault.fs.kind === 'desktop') {
      this.row(el, 'Spellcheck', "Uses your operating system's built-in spell checker, on this computer. Takes effect for newly opened notes.", this.toggle(() => s.spellcheck, (v) => (s.spellcheck = v)));
    } else {
      this.row(el, 'Spellcheck', 'Off by default in the browser: if Chrome\'s "Enhanced spell check" or Edge\'s "Microsoft Editor" is turned on, the browser sends what you type to Google or Microsoft to check it. Only turn this on if those are off. Takes effect for newly opened notes.', this.toggle(() => s.browserSpellcheck, (v) => (s.browserSpellcheck = v)));
    }
    this.row(el, 'Vim key bindings', 'Use Vim keys in the editor. :w saves, :q closes the tab, jk leaves insert mode.', this.toggle(() => s.vimMode, (v) => (s.vimMode = v)));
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

  private number(get: () => number, set: (v: number) => void, min: number, max: number): HTMLElement {
    const input = h('input', { type: 'number', class: 'text-input', value: String(get()), min: String(min), max: String(max), style: { width: '90px' } });
    input.addEventListener('change', () => {
      const v = Math.min(max, Math.max(min, Number(input.value) || min));
      input.value = String(v);
      set(v);
      this.save();
    });
    return input;
  }

  private recovery(el: HTMLElement): void {
    const s = app.settings;
    el.append(h('p', { class: 'setting-desc' }, 'Before a note changes, Cairn keeps the previous version. Versions are stored in the vault\'s .cairn/history folder and never leave this computer.'));
    this.row(el, 'Snapshot interval (minutes)', 'At most one saved version per note in this time. 0 keeps a version before every save.', this.number(() => s.snapshotInterval, (v) => (s.snapshotInterval = v), 0, 120));
    this.row(el, 'Keep versions for (days)', 'Older versions are removed the next time that note changes.', this.number(() => s.snapshotRetentionDays, (v) => (s.snapshotRetentionDays = v), 1, 365));
    this.row(el, 'Browse saved versions', 'Includes notes that have since been deleted.', h('button', { class: 'btn', onclick: () => { this.close(); app.commands.run('file-recovery'); } }, 'Open'));
    this.row(el, 'Clear all saved versions', '', h('button', { class: 'btn mod-warning', onclick: async () => {
      const { history } = await import('../features/history');
      const { confirm, notice } = await import('./modal');
      if (await confirm('Clear saved versions', 'Delete every saved version of every note? Your notes themselves are not touched.')) {
        await history.clear();
        notice('Saved versions cleared');
      }
    } }, 'Clear'));
  }

  private timeline(el: HTMLElement): void {
    const s = app.settings.timeline;
    el.append(h('p', { class: 'setting-desc' }, 'The timeline is built from your notes. Dates can be rough or exact: 2027, 2027-Q2, 2027-06, 2027-W24, 2027-06-17, or a period like 2027-06..2027-06-30.'));
    el.append(h('p', { class: 'setting-desc' }, 'Each top-level folder is its own timeline, with its own colour (right-click its tab on the timeline to change it). A note kept elsewhere can join one with a timeline: property.'));
    this.row(el, 'Milestone tag', 'Notes with this tag (or "type" set to it) are milestones: gates you mark as passed.', this.text(() => s.milestoneTag, (v) => (s.milestoneTag = v.replace(/^#/, '') || 'milestone'), 'milestone'));
    this.row(el, 'Phase tag', 'Notes with this tag are phases. The bullets in a phase note are its steps.', this.text(() => s.phaseTag, (v) => (s.phaseTag = v.replace(/^#/, '') || 'phase'), 'phase'));
    this.row(el, 'Deliverable tag', 'Notes with this tag are deliverables: something you hand over on a date.', this.text(() => s.deliverableTag ?? 'deliverable', (v) => (s.deliverableTag = v.replace(/^#/, '') || 'deliverable'), 'deliverable'));
    this.row(el, 'Folder for new items outside a timeline', 'New items go in the folder of their timeline. This one is used when there is none yet.', this.text(() => s.folder, (v) => (s.folder = v), 'Milestones'));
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

  private privacy(el: HTMLElement): void {
    const desktop = app.vault.fs.kind === 'desktop';
    const list = (items: string[]) => h('ul', { class: 'privacy-list' }, ...items.map((t) => h('li', null, t)));
    el.append(
      h('p', null, 'Cairn has no online features at all: no accounts, sync, AI, telemetry, crash reports or update checks. Your notes are only ever read from and written to the vault folder on this computer.'),
      h('h3', null, 'What stops it from going online'),
      list([
        'The page runs under a strict security policy that forbids every network connection, image, font or frame from the internet.',
        'Images, iframes and other web content written into notes are stripped out before anything is shown.',
        'Web links in notes only open after you confirm, and they open in your normal browser, not in Cairn.',
        ...(desktop
          ? [
              'Desktop app: every web address resolves to "not found", all traffic is pointed at a dead local address, and any request that isn\'t a local file is cancelled.',
              "Desktop app: spellcheck uses your operating system's built-in checker on this computer.",
            ]
          : [
              'Browser version: the browser itself still does its own things (updates, sync, extensions). Extensions can\'t see files opened from your disk unless you allowed "access to file URLs".',
              'Browser version: spellcheck is off by default because Chrome\'s "Enhanced spell check" and Edge\'s "Microsoft Editor" send typed text to Google or Microsoft.',
            ]),
      ]),
      h('h3', null, 'Check it yourself'),
      h('p', null, 'This tries to reach the internet in each way a web page can. Every line should say "Blocked".'),
    );
    const out = h('div', { class: 'net-check-results' });
    const btn = h('button', { class: 'btn mod-cta', onclick: async () => {
      btn.setAttribute('disabled', '');
      out.replaceChildren(h('p', null, 'Checking…'));
      const res = await runNetworkCheck();
      out.replaceChildren(...res.map((r) => h('div', { class: `net-check-row ${r.blocked ? 'is-ok' : 'is-bad'}` }, h('span', { class: 'net-check-badge' }, r.blocked ? 'Blocked' : 'NOT BLOCKED'), h('span', { class: 'net-check-name' }, r.name), h('span', { class: 'net-check-detail' }, r.detail))));
      btn.removeAttribute('disabled');
    } }, 'Run network check');
    el.append(btn, out);
    if (desktop) el.append(h('p', { class: 'setting-desc' }, 'For a guarantee that doesn\'t depend on Cairn at all, ask IT to add an outbound firewall rule that blocks Cairn.exe. Then Windows itself refuses any connection.'));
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
