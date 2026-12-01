import { app } from '../app';
import { formatHotkey, h, fuzzy, highlightMatches } from './dom';
import { SuggestModal } from './modal';

export interface Command {
  id: string;
  name: string;
  icon?: string;
  /** e.g. "Mod+Shift+F" — Mod is Ctrl on Windows/Linux, Cmd on macOS */
  hotkeys?: string[];
  /** Return false to hide the command (e.g. when no note is open). */
  check?: () => boolean;
  run: () => void | Promise<void>;
}

function eventKey(e: KeyboardEvent): string {
  const parts: string[] = [];
  const mac = navigator.platform.toLowerCase().includes('mac');
  if (mac ? e.metaKey : e.ctrlKey) parts.push('Mod');
  if (mac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');
  let key = e.key;
  if (e.code.startsWith('Key')) key = e.code.slice(3);
  else if (e.code.startsWith('Digit')) key = e.code.slice(5);
  else if (key === ' ') key = 'Space';
  else if (key.length === 1) key = key.toUpperCase();
  parts.push(key);
  return parts.join('+');
}

export class CommandRegistry {
  commands = new Map<string, Command>();
  private recent: string[] = [];

  constructor() {
    window.addEventListener('keydown', (e) => this.handleKey(e), true);
  }

  add(cmd: Command): void {
    this.commands.set(cmd.id, cmd);
  }

  run(id: string): void {
    const cmd = this.commands.get(id);
    if (!cmd || (cmd.check && !cmd.check())) return;
    this.recent = [id, ...this.recent.filter((r) => r !== id)].slice(0, 8);
    void cmd.run();
  }

  available(): Command[] {
    return [...this.commands.values()].filter((c) => !c.check || c.check());
  }

  private handleKey(e: KeyboardEvent): void {
    if (!app.vault || document.querySelector('.modal-backdrop')) return;
    const key = eventKey(e);
    // In a plain browser tab some Ctrl shortcuts belong to the browser, so
    // Alt variants of those are accepted too.
    const alt = key.replace(/^Alt\+/, 'Mod+');
    for (const cmd of this.commands.values()) {
      const hks = cmd.hotkeys ?? [];
      if (hks.includes(key) || (key.startsWith('Alt+') && !key.includes('Mod') && hks.includes(alt) && /^Mod\+[NTW]$/.test(alt))) {
        if (cmd.check && !cmd.check()) continue;
        e.preventDefault();
        e.stopPropagation();
        this.run(cmd.id);
        return;
      }
    }
  }

  openPalette(): void {
    new CommandPalette(this, this.recent).open();
  }
}

class CommandPalette extends SuggestModal<{ cmd: Command; matches: number[] }> {
  constructor(private reg: CommandRegistry, private recent: string[]) {
    super('Type a command…');
    this.setInstructions([['↑↓', 'navigate'], ['↵', 'run'], ['esc', 'dismiss']]);
  }

  getItems(q: string) {
    const cmds = this.reg.available();
    if (!q) {
      const rec = this.recent.map((id) => cmds.find((c) => c.id === id)).filter(Boolean) as Command[];
      const rest = cmds.filter((c) => !this.recent.includes(c.id)).sort((a, b) => a.name.localeCompare(b.name));
      return [...rec, ...rest].map((cmd) => ({ cmd, matches: [] }));
    }
    return cmds
      .map((cmd) => ({ cmd, r: fuzzy(q, cmd.name) }))
      .filter((x) => x.r)
      .sort((a, b) => b.r!.score - a.r!.score)
      .map((x) => ({ cmd: x.cmd, matches: x.r!.matches }));
  }

  renderItem(item: { cmd: Command; matches: number[] }, el: HTMLElement): void {
    el.append(h('span', { class: 'suggestion-title' }, highlightMatches(item.cmd.name, item.matches)));
    if (item.cmd.hotkeys?.length) el.append(h('span', { class: 'suggestion-hotkey' }, h('kbd', null, formatHotkey(item.cmd.hotkeys[0]))));
  }

  choose(item: { cmd: Command }): void {
    this.reg.run(item.cmd.id);
  }
}
