import { app } from '../app';
import { saveSettings } from '../core/settings';
import { h } from '../ui/dom';
import { notice } from '../ui/modal';

/**
 * CSS snippets: .css files in the vault's .obsidian/snippets (shared with
 * Obsidian) and .cairn/snippets (Cairn only). Which ones are on starts from
 * Obsidian's own list and is then remembered in Cairn's settings. Snippets
 * can't reach the network: the page's security policy blocks web fonts,
 * remote images and @import of remote stylesheets.
 */

const FOLDERS = ['.obsidian/snippets', '.cairn/snippets'];

export interface Snippet {
  name: string;
  path: string;
  folder: string;
}

export async function listSnippets(): Promise<Snippet[]> {
  const out: Snippet[] = [];
  for (const folder of FOLDERS) {
    for (const file of await app.vault.fs.listFolder(folder)) {
      if (!file.toLowerCase().endsWith('.css')) continue;
      const name = file.slice(0, -4);
      if (!out.some((s) => s.name === name)) out.push({ name, path: `${folder}/${file}`, folder });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

function enabled(): string[] {
  return app.settings.enabledSnippets ?? [];
}

/**
 * Load the enabled snippets. Everything is read first and then swapped in at once, touching only
 * styles whose CSS changed: removing them all and adding them back as each file is read would show
 * the app without them for a moment (a flash every time the window regains focus).
 */
export async function applySnippets(): Promise<number> {
  const on = new Set(enabled());
  const wanted: { name: string; css: string }[] = [];
  for (const s of await listSnippets()) {
    if (!on.has(s.name)) continue;
    try {
      wanted.push({ name: s.name, css: await app.vault.fs.read(s.path) });
    } catch {
      /* unreadable: skip */
    }
  }
  const current = new Map<string, HTMLStyleElement>();
  document.querySelectorAll<HTMLStyleElement>('style[data-cairn-snippet]').forEach((el) => {
    if (current.has(el.dataset.cairnSnippet!)) el.remove();
    else current.set(el.dataset.cairnSnippet!, el);
  });
  const keep = new Set(wanted.map((w) => w.name));
  for (const [name, el] of current) if (!keep.has(name)) el.remove();
  // In name order, as Obsidian does, so later snippets win. Styles already there aren't moved (that restyles the page).
  let prev: HTMLStyleElement | null = null;
  const first = wanted.map((w) => current.get(w.name)).find((el) => el && el.isConnected) ?? null;
  for (const w of wanted) {
    let el = current.get(w.name);
    if (!el?.isConnected) {
      el = h('style', { 'data-cairn-snippet': w.name }) as HTMLStyleElement;
      if (prev) prev.after(el);
      else if (first) first.before(el);
      else document.head.appendChild(el);
    }
    if (el.textContent !== w.css) el.textContent = w.css;
    prev = el;
  }
  return wanted.length;
}

export async function setSnippetEnabled(name: string, on: boolean): Promise<void> {
  const list = new Set(enabled());
  if (on) list.add(name);
  else list.delete(name);
  app.settings.enabledSnippets = [...list];
  await saveSettings(app.vault, app.settings);
  await applySnippets();
}

/** Settings → Appearance section listing the snippets with on/off switches. */
export async function renderSnippetSettings(el: HTMLElement, row: (name: string, desc: string, control: HTMLElement) => void): Promise<void> {
  const header = h('div', { class: 'setting-item setting-heading' },
    h('div', { class: 'setting-info' }, h('div', { class: 'setting-name' }, 'CSS snippets'), h('div', { class: 'setting-desc' }, 'Put .css files in .obsidian/snippets or .cairn/snippets inside your vault. Snippets written for Obsidian mostly work, since Cairn understands Obsidian\'s CSS variables and class names. Web fonts and remote images in snippets are blocked.')),
    h('div', { class: 'setting-control' }, h('button', { class: 'btn btn-small', onclick: async () => { const n = await applySnippets(); notice(`Reloaded ${n} snippet${n === 1 ? '' : 's'}`); el.replaceChildren(); void renderSnippetSettings(el, row); } }, 'Reload')));
  el.appendChild(header);
  const list = await listSnippets();
  if (!list.length) {
    el.appendChild(h('div', { class: 'setting-desc', style: { padding: '8px 0' } }, 'No snippets found.'));
    return;
  }
  const on = new Set(enabled());
  for (const s of list) {
    const t = h('div', { class: `toggle${on.has(s.name) ? ' is-on' : ''}`, role: 'switch', tabindex: '0' });
    t.addEventListener('click', async () => {
      const next = !t.classList.contains('is-on');
      t.classList.toggle('is-on', next);
      await setSnippetEnabled(s.name, next);
    });
    row(s.name, s.folder, t);
  }
}

export function registerSnippets(): void {
  void applySnippets();
  // Pick up edits made in another editor when the window regains focus.
  window.addEventListener('focus', () => void applySnippets());
  app.commands.add({ id: 'reload-snippets', name: 'Reload CSS snippets', run: async () => notice(`Loaded ${await applySnippets()} CSS snippet(s)`) });
}
