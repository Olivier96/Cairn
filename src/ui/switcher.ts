import { app } from '../app';
import type { TFile } from '../core/vault';
import { fuzzy, h, highlightMatches, isMod } from './dom';
import { SuggestModal } from './modal';

interface Item {
  file: TFile | null;
  label: string;
  alias?: string;
  matches: number[];
  score: number;
  unresolved?: string;
}

export class QuickSwitcher extends SuggestModal<Item> {
  constructor() {
    super('Find or create a note…', 'switcher');
    this.setInstructions([['↑↓', 'navigate'], ['↵', 'open'], [`${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'} ↵`, 'open in new tab'], ['shift ↵', 'create'], ['esc', 'dismiss']]);
  }

  getItems(q: string): Item[] {
    const vault = app.vault;
    if (!q.trim()) {
      const recent = app.workspace.recent.map((p) => vault.getFile(p)).filter(Boolean) as TFile[];
      const rest = vault.allFiles().filter((f) => !app.workspace.recent.includes(f.path)).sort((a, b) => b.mtime - a.mtime);
      return [...recent, ...rest].slice(0, 50).map((file) => ({ file, label: file.ext === 'md' ? file.basename : file.name, matches: [], score: 0 }));
    }
    const out: Item[] = [];
    for (const file of vault.allFiles()) {
      const label = file.ext === 'md' ? file.basename : file.name;
      const r = fuzzy(q, label);
      const rp = r ? null : fuzzy(q, file.path);
      if (r) out.push({ file, label, matches: r.matches, score: r.score + (file.ext === 'md' ? 5 : 0) });
      else if (rp) out.push({ file, label, matches: [], score: rp.score - 50 });
      for (const alias of vault.meta.get(file.path)?.aliases ?? []) {
        const ra = fuzzy(q, alias);
        if (ra) out.push({ file, label: alias, alias: file.basename, matches: ra.matches, score: ra.score - 1 });
      }
    }
    const seen = new Set<string>();
    for (const m of vault.unresolved.values()) {
      for (const l of m.keys()) {
        if (seen.has(l)) continue;
        seen.add(l);
        const r = fuzzy(q, l);
        if (r && r.score > 0) out.push({ file: null, label: l, matches: r.matches, score: r.score - 100, unresolved: l });
      }
    }
    return out.sort((a, b) => b.score - a.score);
  }

  renderItem(item: Item, el: HTMLElement): void {
    el.append(h('div', { class: 'suggestion-title' }, highlightMatches(item.label, item.matches), item.alias ? h('span', { class: 'suggestion-aux' }, ` → ${item.alias}`) : null));
    if (item.file?.parent) el.append(h('div', { class: 'suggestion-note' }, item.file.parent));
    if (item.unresolved) el.append(h('div', { class: 'suggestion-note' }, 'Not created yet'));
    if (item.file && item.file.ext !== 'md') el.append(h('span', { class: 'nav-file-tag' }, item.file.ext));
  }

  emptyText(): string {
    return 'No notes found. Press Shift+Enter to create one.';
  }

  choose(item: Item, e: KeyboardEvent | MouseEvent): void {
    if (item.file) void app.workspace.openFile(item.file.path, { newTab: isMod(e) });
    else if (item.unresolved) void app.workspace.openLinkText(item.unresolved, '', { newTab: isMod(e) });
  }

  chooseEmpty(q: string, e: KeyboardEvent): void {
    const name = q.trim();
    if (!name) return;
    void app.workspace.openLinkText(name, app.workspace.getActiveFile()?.path ?? '', { newTab: isMod(e) });
  }
}
