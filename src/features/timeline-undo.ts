import { app } from '../app';
import { notice } from '../ui/modal';

interface Step {
  label: string;
  /** Each note the step changed, as it was before and after. */
  files: Map<string, { before: string; after: string }>;
}

const LIMIT = 100;

function names(paths: string[]): string {
  const list = paths.map((p) => p.split('/').pop()!.replace(/\.md$/, ''));
  return list.length === 1 ? `"${list[0]}"` : `${list.slice(0, -1).map((n) => `"${n}"`).join(', ')} and "${list[list.length - 1]}"`;
}

/**
 * Undo and redo for changes made from the timeline. A step remembers the text of
 * every note it wrote, before and after, and undoing puts those notes back exactly
 * as they were. A note that was edited somewhere else in the meantime is never
 * overwritten: the step is skipped instead.
 */
class TimelineHistory {
  private done: Step[] = [];
  private undone: Step[] = [];
  private current: Map<string, string> | null = null;
  private listeners = new Set<() => void>();

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }

  get undoLabel(): string | null {
    return this.done[this.done.length - 1]?.label ?? null;
  }

  get redoLabel(): string | null {
    return this.undone[this.undone.length - 1]?.label ?? null;
  }

  /** Notes written so far by the step that's running. */
  written(): Set<string> {
    return new Set(this.current?.keys() ?? []);
  }

  /** Run `fn` as one step that can be undone. Steps started inside it become part of it. */
  async record<T>(label: string, fn: () => Promise<T>): Promise<T> {
    if (this.current) return fn();
    const before = new Map<string, string>();
    this.current = before;
    const off = app.vault.on('before-change', (path: string, previous: string, origin?: unknown) => {
      // Ticking a task from the timeline is written by the tasks module, so its writes count too while a step runs.
      if ((origin === 'timeline' || origin === 'tasks') && !before.has(path)) before.set(path, previous);
    });
    try {
      return await fn();
    } finally {
      off();
      this.current = null;
      const files = new Map<string, { before: string; after: string }>();
      for (const [path, b] of before) {
        const a = app.vault.content.get(path);
        if (a != null && a !== b) files.set(path, { before: b, after: a });
      }
      if (files.size) {
        this.done.push({ label, files });
        if (this.done.length > LIMIT) this.done.shift();
        this.undone = [];
        this.changed();
      }
    }
  }

  undo(): Promise<void> {
    return this.step(this.done, this.undone, 'before', 'after', 'Undone', 'undo');
  }

  redo(): Promise<void> {
    return this.step(this.undone, this.done, 'after', 'before', 'Redone', 'redo');
  }

  private async step(from: Step[], to: Step[], put: 'before' | 'after', expect: 'before' | 'after', done: string, verb: string): Promise<void> {
    const s = from.pop();
    if (!s) {
      notice(`Nothing to ${verb} on the timeline.`);
      return;
    }
    const moved = [...s.files].filter(([path, f]) => app.vault.content.get(path) !== f[expect]).map(([path]) => path);
    if (moved.length) {
      this.changed();
      notice(`Can't ${verb} "${s.label}": ${names(moved)} changed since.`, 5000);
      return;
    }
    for (const [path, f] of s.files) await app.vault.write(path, f[put], 'timeline-undo');
    to.push(s);
    this.changed();
    notice(`${done}: ${s.label}`);
  }
}

export const timelineHistory = new TimelineHistory();
