import './styles.css';
import { app } from './app';
import { debounce } from './core/events';
import { Vault } from './core/vault';
import { loadSettings } from './core/settings';
import type { FsAdapter } from './fs/types';
import { FsaAdapter, ensurePermission, loadHandle, pickFolder, saveHandle, supportsFolderAccess } from './fs/fsa';
import { NativeAdapter, native } from './fs/native';
import { CommandRegistry } from './ui/commands';
import { Workspace } from './ui/workspace';
import { Layout } from './ui/layout';
import { FileExplorer } from './ui/explorer';
import { BacklinksPanel, BookmarksPanel, OutgoingPanel, OutlinePanel, SearchPanel, TagsPanel } from './ui/panels';
import { NoteActions } from './features/notes';
import { MarkdownView } from './views/markdown';
import { EmptyView, FileView } from './views/basic';
import { QuickSwitcher } from './ui/switcher';
import { SettingsModal, applyAppearance } from './ui/settings';
import { installHoverPreviews } from './ui/hover';
import { h, icon } from './ui/dom';
import { notice } from './ui/modal';
import { showMenu } from './ui/menu';
import { createDemoVault, demoFiles, resetDemoVault } from './demo';
import { MemoryAdapter } from './fs/memory';
import { registerGraph } from './views/graph';
import { registerCanvas } from './views/canvas';
import { registerTasks } from './features/tasks';
import { registerDailyAndTemplates } from './features/daily';
import { registerBases } from './features/bases';
import { registerMermaid } from './features/mermaid';
import { registerComposer } from './features/composer';
import { registerEditorExtras } from './features/editor-extras';
import { registerHistory } from './features/history';
import { registerExport } from './features/export';
import { registerSnippets } from './features/snippets';
import { registerTimeline } from './features/timeline-view';

const FILE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'avif', 'pdf', 'mp3', 'wav', 'm4a', 'ogg', 'flac', 'mp4', 'webm', 'ogv', 'mov'];

async function boot(): Promise<void> {
  (window as unknown as { cairn: typeof app }).cairn = app; // handy in devtools
  app.root = document.getElementById('app')!;
  app.commands = new CommandRegistry();
  document.body.classList.add('theme-dark');
  const api = native();
  if (api) {
    document.body.classList.add('is-desktop', `platform-${api.platform}`);
    const recents = await api.recentVaults();
    if (recents[0]) {
      const name = await api.openVault(recents[0]);
      if (name) return openVault(new NativeAdapter(api, name));
    }
    return showWelcome(null);
  }
  const params = new URLSearchParams(location.search);
  if (params.has('demo')) return openDemo();
  const last = supportsFolderAccess() ? await loadHandle('last') : null;
  if (last && (await ensurePermission(last, false))) return openVault(new FsaAdapter(last));
  showWelcome(last);
}

async function openDemo(): Promise<void> {
  let adapter: FsAdapter;
  try {
    adapter = new FsaAdapter(await createDemoVault(), 'demo');
  } catch {
    // Pages opened from a file:// URL have no private storage; keep the demo in memory.
    adapter = new MemoryAdapter('Cairn demo', demoFiles());
  }
  await openVault(adapter);
}

function showWelcome(last: FileSystemDirectoryHandle | null): void {
  const api = native();
  const canOpen = !!api || supportsFolderAccess();
  const recentList = h('div', { class: 'welcome-recent' });
  if (api) {
    void api.recentVaults().then((list) => {
      for (const p of list) {
        recentList.appendChild(h('button', { class: 'welcome-recent-item', title: p, onclick: async () => {
          const name = await api.openVault(p);
          if (name) await openVault(new NativeAdapter(api, name));
          else notice("That folder can't be opened anymore.");
        } }, icon('Folder', 15), h('span', null, p.split(/[\\/]/).pop() ?? p), h('span', { class: 'welcome-path' }, p)));
      }
    });
  }
  const open = async () => {
    if (api) {
      const path = await api.pickVault();
      if (path) {
        const name = await api.openVault(path);
        if (name) await openVault(new NativeAdapter(api, name));
      }
      return;
    }
    const handle = await pickFolder();
    if (!handle) return;
    if (!(await ensurePermission(handle, true))) {
      notice('Cairn needs permission to read and save files in that folder.');
      return;
    }
    await saveHandle('last', handle);
    await openVault(new FsaAdapter(handle));
  };
  app.root.replaceChildren(
    h('div', { class: 'welcome' },
      h('div', { class: 'welcome-card' },
        h('div', { class: 'welcome-logo' }, icon('Mountain', 44)),
        h('h1', null, 'Cairn'),
        h('p', { class: 'welcome-sub' }, 'Local Markdown notes. Works with your existing vault. No plugins, no network.'),
        canOpen
          ? h('button', { class: 'btn mod-cta welcome-btn', onclick: open }, icon('FolderOpen', 16), ' Open folder as vault')
          : h('p', { class: 'welcome-warning' }, "This browser can't open folders on disk. Use Chrome or Microsoft Edge, or the desktop app."),
        last
          ? h('button', { class: 'btn welcome-btn', onclick: async () => {
              if (await ensurePermission(last, true)) await openVault(new FsaAdapter(last));
            } }, icon('RefreshCw', 16), ` Reopen "${last.name}"`)
          : null,
        recentList,
        !api ? h('button', { class: 'btn welcome-btn mod-subtle', onclick: () => void openDemo() }, icon('Play', 16), ' Try the demo vault') : null,
        h('p', { class: 'welcome-hint' }, 'Pick the folder that contains your notes (the one with the .obsidian folder inside). Cairn reads your Obsidian settings but never changes them.'))),
  );
}

async function openVault(fs: FsAdapter): Promise<void> {
  const status = h('div', { class: 'loading-status' }, `Opening ${fs.name}…`);
  app.root.replaceChildren(h('div', { class: 'welcome' }, h('div', { class: 'welcome-card' }, h('div', { class: 'welcome-logo spin' }, icon('Mountain', 44)), status)));

  const vault = new Vault(fs);
  app.vault = vault;
  await vault.load((done, total) => (status.textContent = `Reading notes… ${done} / ${total}`));
  const { settings, imported } = await loadSettings(vault);
  app.settings = settings;
  applyAppearance(settings);

  app.workspace = new Workspace();
  app.notes = new NoteActions();
  const saveLayout = debounce(() => {
    void vault.writeJson('.cairn/workspace.json', { workspace: app.workspace.serialize(), layout: app.layout.serialize(), explorer: explorer.serialize() });
  }, 800);
  app.layout = new Layout(() => saveLayout());
  app.workspace.on('layout-change', () => saveLayout());

  app.workspace.registerView('markdown', (leaf) => new MarkdownView(leaf), ['md']);
  app.workspace.registerView('file', (leaf) => new FileView(leaf), FILE_EXTS);
  app.workspace.registerView('unknown', (leaf) => new FileView(leaf));
  app.workspace.registerView('empty', (leaf) => new EmptyView(leaf));

  const explorer = new FileExplorer();
  const search = new SearchPanel();
  const bookmarks = new BookmarksPanel();
  app.layout.left.add(explorer);
  app.layout.left.add(search);
  app.layout.left.add(bookmarks);
  app.layout.left.add(new TagsPanel());
  app.layout.right.add(new BacklinksPanel());
  app.layout.right.add(new OutgoingPanel());
  app.layout.right.add(new OutlinePanel());

  registerCoreCommands(imported);
  registerGraph();
  registerCanvas();
  registerDailyAndTemplates();
  registerTasks();
  registerBases();
  registerMermaid();
  registerComposer();
  registerEditorExtras();
  registerHistory();
  registerExport();
  registerSnippets();
  registerTimeline();

  app.layout.addRibbon({ id: 'switcher', icon: 'Search', title: 'Open quick switcher (Ctrl+O)', run: () => app.commands.run('switcher') });
  app.layout.addRibbon({ id: 'palette', icon: 'Command', title: 'Open command palette (Ctrl+P)', run: () => app.commands.run('command-palette') });
  app.layout.addRibbon({ id: 'vault', icon: 'Mountain', title: 'Switch vault', bottom: true, run: (e) => vaultMenu(e) });
  app.layout.addRibbon({ id: 'settings', icon: 'Settings', title: 'Settings (Ctrl+,)', bottom: true, run: () => app.commands.run('settings') });

  app.root.replaceChildren(app.layout.el);
  installHoverPreviews();

  const saved = await vault.readJson<any>('.cairn/workspace.json');
  explorer.restore(saved?.explorer);
  app.layout.restore(saved?.layout);
  await app.workspace.restore(saved?.workspace);
  if (!saved && vault.getFile('Welcome.md') && app.workspace.activeLeaf?.view.type === 'empty') await app.workspace.openFile('Welcome.md');
  explorer.render();
  void bookmarks.load();
  app.workspace.bindVault();
  wireStatusBar();
  document.title = `${vault.name} - Cairn`;

  // Pick up changes made outside the app (sync tools, another editor…).
  const refresh = debounce(() => void vault.refresh(), 400);
  fs.onExternalChange?.(refresh);
  // A graphics process crash makes the window flash black; say what can be done about it (once).
  let toldGraphics = false;
  window.cairnNative?.onGraphicsCrash?.(() => {
    if (toldGraphics) return;
    toldGraphics = true;
    notice('The graphics driver stopped responding and was restarted, which makes the window flash. If it keeps happening, turn off Hardware acceleration in Settings → Appearance.', 15000);
  });
  window.addEventListener('focus', refresh);

  app.on('save-error', (path: string, e: unknown) => notice(`Couldn't save ${path}: ${e}`, 8000));
  window.addEventListener('beforeunload', (e) => {
    let pending = false;
    for (const l of app.workspace.allLeaves()) {
      if (l.view instanceof MarkdownView) {
        void l.view.flush();
        pending = true;
      }
    }
    saveLayout.flush();
    if (pending && fs.kind !== 'desktop' && document.querySelector('.is-saving')) e.preventDefault();
  });
  window.cairnNative?.onBeforeClose?.(async () => {
    await Promise.all(app.workspace.allLeaves().map((l) => (l.view instanceof MarkdownView ? l.view.flush() : undefined)));
    saveLayout.flush();
  });
  if (imported.length && !saved) notice(`Imported settings from .obsidian (${imported.join(', ')})`, 5000);
}

function vaultMenu(e: MouseEvent): void {
  const api = native();
  showMenu(e, [
    { title: `Current: ${app.vault.name}`, icon: 'Mountain', disabled: true },
    'separator',
    {
      title: 'Open another vault…',
      icon: 'FolderOpen',
      onClick: async () => {
        if (api) {
          const path = await api.pickVault();
          if (path && (await api.openVault(path))) location.reload();
          return;
        }
        const handle = await pickFolder();
        if (handle && (await ensurePermission(handle, true))) {
          await saveHandle('last', handle);
          location.href = location.pathname;
        }
      },
    },
    ...(app.vault.fs.kind === 'demo'
      ? [{ title: 'Reset demo vault', icon: 'RefreshCw', onClick: async () => { await resetDemoVault(); location.reload(); } }]
      : []),
    { title: 'Reload files from disk', icon: 'RefreshCw', onClick: () => void app.vault.refresh().then(() => notice('Vault reloaded')) },
  ]);
}

function activeMarkdown(): MarkdownView | null {
  const v = app.workspace.activeLeaf?.view;
  return v instanceof MarkdownView ? v : null;
}

function registerCoreCommands(imported: string[]): void {
  const c = app.commands;
  const ws = app.workspace;
  c.add({ id: 'command-palette', name: 'Open command palette', hotkeys: ['Mod+P'], run: () => c.openPalette() });
  c.add({ id: 'switcher', name: 'Quick switcher: Open file', hotkeys: ['Mod+O'], run: () => { new QuickSwitcher().open(); } });
  c.add({ id: 'new-note', name: 'Create new note', hotkeys: ['Mod+N'], run: () => void app.notes.createNote() });
  c.add({ id: 'new-note-split', name: 'Create new note to the right', run: async () => {
    const path = app.vault.availablePath(app.notes.newNoteFolder(), 'Untitled', 'md');
    await app.vault.create(path, '');
    await ws.openFile(path, { split: true });
    app.emit('focus-title');
  } });
  c.add({ id: 'new-folder', name: 'Create new folder', run: () => void app.notes.createFolder() });
  c.add({ id: 'new-tab', name: 'New tab', hotkeys: ['Mod+T'], run: () => void (ws.activeLeaf?.pane ?? ws.panes[0]).newTab() });
  c.add({ id: 'close-tab', name: 'Close current tab', hotkeys: ['Mod+W'], check: () => !!ws.activeLeaf, run: () => ws.activeLeaf?.close() });
  c.add({ id: 'close-others', name: 'Close all other tabs', check: () => !!ws.activeLeaf, run: () => ws.activeLeaf!.pane.leaves.filter((l) => l !== ws.activeLeaf).forEach((l) => l.close()) });
  const cycle = (dir: 1 | -1) => {
    const leaf = ws.activeLeaf;
    if (!leaf) return;
    const leaves = leaf.pane.leaves;
    const next = leaves[(leaves.indexOf(leaf) + dir + leaves.length) % leaves.length];
    ws.setActiveLeaf(next, true);
  };
  c.add({ id: 'next-tab', name: 'Go to next tab', hotkeys: ['Mod+Tab', 'Mod+PageDown'], run: () => cycle(1) });
  c.add({ id: 'prev-tab', name: 'Go to previous tab', hotkeys: ['Mod+Shift+Tab', 'Mod+PageUp'], run: () => cycle(-1) });
  c.add({ id: 'back', name: 'Navigate back', hotkeys: ['Alt+ArrowLeft'], run: () => void ws.activeLeaf?.goBack() });
  c.add({ id: 'forward', name: 'Navigate forward', hotkeys: ['Alt+ArrowRight'], run: () => void ws.activeLeaf?.goForward() });
  c.add({ id: 'split-right', name: 'Split right', hotkeys: ['Mod+\\'], check: () => !!ws.activeLeaf, run: () => void ws.splitLeaf(ws.activeLeaf!) });
  c.add({ id: 'toggle-reading', name: 'Toggle reading view', hotkeys: ['Mod+E'], check: () => !!activeMarkdown(), run: () => activeMarkdown()?.toggleReading() });
  c.add({ id: 'toggle-source', name: 'Toggle Live Preview / Source mode', check: () => !!activeMarkdown(), run: () => activeMarkdown()?.toggleSource() });
  c.add({ id: 'search', name: 'Search in all files', hotkeys: ['Mod+Shift+F'], run: () => app.layout.left.show('search') });
  c.add({ id: 'find', name: 'Search in current file', check: () => !!activeMarkdown(), run: () => {
    const ed = activeMarkdown()?.editor;
    if (ed) {
      ed.focus();
      import('@codemirror/search').then((m) => m.openSearchPanel(ed));
    }
  } });
  c.add({ id: 'files', name: 'Show file explorer', run: () => app.layout.left.show('files') });
  c.add({ id: 'tags', name: 'Show tags', run: () => app.layout.left.show('tags') });
  c.add({ id: 'bookmarks', name: 'Show bookmarks', run: () => app.layout.left.show('bookmarks') });
  c.add({ id: 'backlinks', name: 'Show backlinks', run: () => app.layout.right.show('backlinks') });
  c.add({ id: 'outgoing', name: 'Show outgoing links', run: () => app.layout.right.show('outgoing') });
  c.add({ id: 'outline', name: 'Show outline', run: () => app.layout.right.show('outline') });
  c.add({ id: 'toggle-left', name: 'Toggle left sidebar', run: () => app.layout.left.toggle() });
  c.add({ id: 'toggle-right', name: 'Toggle right sidebar', run: () => app.layout.right.toggle() });
  c.add({ id: 'settings', name: 'Open settings', hotkeys: ['Mod+,'], run: () => { new SettingsModal(imported).open(); } });
  c.add({ id: 'rename', name: 'Rename file', hotkeys: ['F2'], check: () => !!ws.getActiveFile(), run: () => void app.notes.rename(ws.getActiveFile()!.path) });
  c.add({ id: 'move', name: 'Move current file to another folder', check: () => !!ws.getActiveFile(), run: () => void app.notes.promptMove(ws.getActiveFile()!.path) });
  c.add({ id: 'delete', name: 'Delete current file', check: () => !!ws.getActiveFile(), run: () => void app.notes.delete(ws.getActiveFile()!.path) });
  c.add({ id: 'duplicate', name: 'Make a copy of the current file', check: () => !!ws.getActiveFile(), run: () => void app.notes.duplicate(ws.getActiveFile()!.path) });
  c.add({ id: 'reveal', name: 'Reveal current file in navigation', check: () => !!ws.getActiveFile(), run: () => ws.revealFile(ws.getActiveFile()!.path) });
  c.add({ id: 'bookmark', name: 'Bookmark current file', check: () => !!ws.getActiveFile(), run: () => app.emit('bookmark', { type: 'file', path: ws.getActiveFile()!.path }) });
  c.add({ id: 'copy-link', name: 'Copy link to current file', check: () => !!ws.getActiveFile(), run: () => void navigator.clipboard?.writeText(app.notes.linkTo(ws.getActiveFile()!, '')) });
  c.add({ id: 'toggle-theme', name: 'Toggle light / dark theme', run: () => {
    app.settings.theme = document.body.classList.contains('theme-dark') ? 'light' : 'dark';
    applyAppearance(app.settings);
    void import('./core/settings').then((m) => m.saveSettings(app.vault, app.settings));
  } });
  c.add({ id: 'reload', name: 'Reload files from disk', run: () => void app.vault.refresh().then(() => notice('Vault reloaded')) });
  c.add({ id: 'open-vault', name: 'Open another vault', run: () => {
    const btn = document.querySelector<HTMLElement>('[data-ribbon="vault"]');
    btn?.click();
  } });
}

function wireStatusBar(): void {
  const update = debounce(() => {
    const md = activeMarkdown();
    const file = app.workspace.getActiveFile();
    if (md && md.mode !== 'reading') {
      const s = md.stats();
      app.layout.setStatus('words', `${s.words.toLocaleString()} ${s.words === 1 ? 'word' : 'words'} · ${s.chars.toLocaleString()} characters`, 2);
    } else app.layout.setStatus('words', null);
    if (file && file.ext === 'md') {
      const n = app.vault.backlinks(file.path).length;
      const el = h('span', { class: 'status-clickable', onclick: () => app.layout.right.show('backlinks') }, `${n} ${n === 1 ? 'backlink' : 'backlinks'}`);
      app.layout.setStatus('backlinks', el, 1);
    } else app.layout.setStatus('backlinks', null);
    if (md) app.layout.setStatus('mode', h('span', { class: 'status-clickable', title: 'Switch mode', onclick: () => md.mode === 'reading' ? md.toggleReading() : md.toggleSource() }, md.mode === 'reading' ? 'Reading' : md.mode === 'source' ? 'Source' : 'Live Preview'), 3);
    else app.layout.setStatus('mode', null);
  }, 150);
  app.workspace.on('active-leaf-change', update);
  app.on('editor-change', update);
  app.on('mode-change', update);
  app.vault.on('changed', update);
  document.addEventListener('selectionchange', update);
  update();
}

void boot().catch((e) => {
  console.error(e);
  document.getElementById('app')!.replaceChildren(h('div', { class: 'welcome' }, h('div', { class: 'welcome-card' }, h('h1', null, 'Something went wrong'), h('pre', null, String(e?.stack ?? e)))));
});
