import { app } from '../app';
import type { TFile } from '../core/vault';
import { h, icon, relativeTime, fuzzy, highlightMatches } from '../ui/dom';
import { Modal, SuggestModal, notice, confirm } from '../ui/modal';
import './history.css';

/**
 * File recovery. Before a note is changed (by you, by a rename, or by another
 * program), the old version is kept as a snapshot — at most one per note every
 * few minutes. Snapshots live in the vault at .cairn/history/, so they travel
 * with the vault and work the same in the browser and desktop builds.
 */

interface Snapshot {
  t: number;
  text: string;
}

interface HistoryFile {
  path: string;
  snapshots: Snapshot[];
}

type HistoryIndex = Record<string, { path: string; last: number; count: number }>;

const DIR = '.cairn/history';
const INDEX = `${DIR}/index.json`;
const MAX_PER_FILE = 80;

function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0') + s.length.toString(36);
}

const fileFor = (path: string) => `${DIR}/${hash(path)}.json`;

class HistoryStore {
  private index: HistoryIndex | null = null;
  private queue: Promise<void> = Promise.resolve();

  private async loadIndex(): Promise<HistoryIndex> {
    if (!this.index) this.index = (await app.vault.readJson<HistoryIndex>(INDEX)) ?? {};
    return this.index;
  }

  private async saveIndex(): Promise<void> {
    if (this.index) await app.vault.writeJson(INDEX, this.index);
  }

  async read(path: string): Promise<HistoryFile> {
    const data = await app.vault.readJson<HistoryFile>(fileFor(path));
    return data && data.path === path ? data : { path, snapshots: [] };
  }

  /** Serialize writes so concurrent saves never clobber each other. */
  private enqueue(fn: () => Promise<void>): Promise<void> {
    this.queue = this.queue.then(fn).catch((e) => console.warn('[cairn] file recovery', e));
    return this.queue;
  }

  maybeSnapshot(path: string, previous: string): void {
    if (!path.endsWith('.md') || path.startsWith('.')) return;
    void this.enqueue(async () => {
      const index = await this.loadIndex();
      const key = hash(path);
      const intervalMs = Math.max(0, app.settings.snapshotInterval) * 60_000;
      const entry = index[key];
      if (entry && entry.path === path && Date.now() - entry.last < intervalMs) return;
      const hist = await this.read(path);
      const lastText = hist.snapshots[hist.snapshots.length - 1]?.text;
      const now = Date.now();
      if (lastText !== previous) hist.snapshots.push({ t: now, text: previous });
      const cutoff = now - Math.max(1, app.settings.snapshotRetentionDays) * 86_400_000;
      hist.snapshots = hist.snapshots.filter((s) => s.t >= cutoff).slice(-MAX_PER_FILE);
      await app.vault.writeJson(fileFor(path), hist);
      index[key] = { path, last: now, count: hist.snapshots.length };
      await this.saveIndex();
    });
  }

  rename(from: string, to: string): void {
    void this.enqueue(async () => {
      const hist = await this.read(from);
      if (!hist.snapshots.length) return;
      hist.path = to;
      await app.vault.writeJson(fileFor(to), hist);
      await app.vault.fs.remove(fileFor(from)).catch(() => undefined);
      const index = await this.loadIndex();
      delete index[hash(from)];
      index[hash(to)] = { path: to, last: Date.now(), count: hist.snapshots.length };
      await this.saveIndex();
    });
  }

  async list(): Promise<{ path: string; last: number; count: number }[]> {
    await this.queue;
    return Object.values(await this.loadIndex()).sort((a, b) => b.last - a.last);
  }

  async snapshotNow(path: string, text: string): Promise<void> {
    await this.enqueue(async () => {
      const hist = await this.read(path);
      if (hist.snapshots[hist.snapshots.length - 1]?.text === text) return;
      hist.snapshots.push({ t: Date.now(), text });
      hist.snapshots = hist.snapshots.slice(-MAX_PER_FILE);
      await app.vault.writeJson(fileFor(path), hist);
      const index = await this.loadIndex();
      index[hash(path)] = { path, last: Date.now(), count: hist.snapshots.length };
      await this.saveIndex();
    });
  }

  async clear(): Promise<void> {
    await this.enqueue(async () => {
      for (const { path } of Object.values(await this.loadIndex())) await app.vault.fs.remove(fileFor(path)).catch(() => undefined);
      this.index = {};
      await this.saveIndex();
    });
  }
}

export const history = new HistoryStore();

// ------------------------------------------------------------------ diff

type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

/** Line diff (longest common subsequence), trimmed to the changed region for speed. */
export function diffLines(a: string, b: string): DiffLine[] {
  const A = a.split('\n');
  const B = b.split('\n');
  let start = 0;
  while (start < A.length && start < B.length && A[start] === B[start]) start++;
  let endA = A.length;
  let endB = B.length;
  while (endA > start && endB > start && A[endA - 1] === B[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = A.slice(0, start).map((text) => ({ kind: 'same' as const, text }));
  const a2 = A.slice(start, endA);
  const b2 = B.slice(start, endB);
  if (a2.length * b2.length > 4_000_000) {
    out.push(...a2.map((text) => ({ kind: 'del' as const, text })), ...b2.map((text) => ({ kind: 'add' as const, text })));
  } else {
    const n = a2.length;
    const m = b2.length;
    const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = a2[i] === b2[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    let i = 0;
    let j = 0;
    while (i < n && j < m) {
      if (a2[i] === b2[j]) {
        out.push({ kind: 'same', text: a2[i] });
        i++;
        j++;
      } else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ kind: 'del', text: a2[i++] });
      else out.push({ kind: 'add', text: b2[j++] });
    }
    while (i < n) out.push({ kind: 'del', text: a2[i++] });
    while (j < m) out.push({ kind: 'add', text: b2[j++] });
  }
  out.push(...A.slice(endA).map((text) => ({ kind: 'same' as const, text })));
  return out;
}

// ------------------------------------------------------------------ UI

export class HistoryModal extends Modal {
  private list: HTMLElement;
  private preview: HTMLElement;
  private bar: HTMLElement;
  private mode: 'diff' | 'text' = 'diff';
  private selected = 0;

  constructor(private path: string, private hist: HistoryFile, private current: string | null) {
    super(`Version history: ${path.replace(/\.md$/, '')}`, 'history-modal');
    this.list = h('div', { class: 'history-list' });
    this.preview = h('div', { class: 'history-preview' });
    this.bar = h('div', { class: 'history-bar' });
    this.content.append(h('div', { class: 'history-body' }, this.list, h('div', { class: 'history-right' }, this.bar, this.preview)));
    this.render();
  }

  private snaps(): Snapshot[] {
    return [...this.hist.snapshots].reverse();
  }

  private render(): void {
    const snaps = this.snaps();
    this.list.replaceChildren();
    if (!snaps.length) {
      this.list.append(h('div', { class: 'pane-empty' }, 'No earlier versions yet. A snapshot is kept the first time a note changes, then at most every few minutes.'));
      this.preview.replaceChildren();
      this.bar.replaceChildren();
      return;
    }
    snaps.forEach((s, i) => {
      const d = this.current != null ? diffLines(s.text, this.current) : [];
      const added = d.filter((x) => x.kind === 'add').length;
      const removed = d.filter((x) => x.kind === 'del').length;
      const item = h('div', { class: `history-item${i === this.selected ? ' is-selected' : ''}`, onclick: () => { this.selected = i; this.render(); } },
        h('div', { class: 'history-time' }, new Date(s.t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })),
        h('div', { class: 'history-meta' }, relativeTime(s.t), this.current != null ? h('span', { class: 'history-stat' }, h('span', { class: 'add' }, `+${removed}`), ' ', h('span', { class: 'del' }, `−${added}`)) : null));
      this.list.append(item);
    });
    const snap = snaps[this.selected];
    this.bar.replaceChildren(
      h('div', { class: 'history-toggle' },
        h('button', { class: `btn btn-small${this.mode === 'diff' ? ' mod-cta' : ''}`, onclick: () => { this.mode = 'diff'; this.render(); }, disabled: this.current == null }, 'Changes since'),
        h('button', { class: `btn btn-small${this.mode === 'text' ? ' mod-cta' : ''}`, onclick: () => { this.mode = 'text'; this.render(); } }, 'Full text')),
      h('div', { class: 'history-actions' },
        h('button', { class: 'btn btn-small', onclick: () => { void navigator.clipboard?.writeText(snap.text); notice('Copied'); } }, icon('Copy', 14), ' Copy'),
        h('button', { class: 'btn btn-small mod-cta', onclick: () => void this.restore(snap) }, icon('Undo2', 14), this.current == null ? ' Restore file' : ' Restore this version')),
    );
    if (this.mode === 'diff' && this.current != null) {
      const diff = diffLines(snap.text, this.current);
      const lines = h('div', { class: 'history-diff' });
      // Show changed lines with 2 lines of context; collapse long unchanged runs.
      const keep = new Set<number>();
      diff.forEach((l, i) => {
        if (l.kind !== 'same') for (let k = i - 2; k <= i + 2; k++) keep.add(k);
      });
      let skipped = 0;
      diff.forEach((l, i) => {
        if (!keep.has(i)) {
          skipped++;
          return;
        }
        if (skipped) {
          lines.append(h('div', { class: 'diff-skip' }, `⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'}`));
          skipped = 0;
        }
        // Read as "what restoring would do": lines only in the snapshot come back (+), lines only in the current note go (−).
        lines.append(h('div', { class: `diff-line diff-${l.kind === 'del' ? 'restore' : l.kind === 'add' ? 'remove' : 'same'}` }, h('span', { class: 'diff-sign' }, l.kind === 'del' ? '+' : l.kind === 'add' ? '−' : ' '), l.text || ' '));
      });
      if (skipped) lines.append(h('div', { class: 'diff-skip' }, `⋯ ${skipped} unchanged line${skipped === 1 ? '' : 's'}`));
      if (!diff.some((l) => l.kind !== 'same')) lines.append(h('div', { class: 'pane-empty' }, 'Same as the current note.'));
      this.preview.replaceChildren(h('div', { class: 'history-legend' }, 'Restoring this version would ', h('span', { class: 'add' }, 'bring back + lines'), ' and ', h('span', { class: 'del' }, 'remove − lines'), '.'), lines);
    } else {
      this.preview.replaceChildren(h('pre', { class: 'history-text' }, snap.text));
    }
  }

  private async restore(snap: Snapshot): Promise<void> {
    const exists = !!app.vault.getFile(this.path);
    const ok = await confirm('Restore version', `Replace ${exists ? 'the current note' : 'the deleted note'} with the version from ${new Date(snap.t).toLocaleString()}? ${exists ? 'The current text is kept as a snapshot, so you can undo this.' : ''}`, 'Restore', false);
    if (!ok) return;
    if (exists) {
      await history.snapshotNow(this.path, this.current ?? '');
      await app.vault.write(this.path, snap.text);
    } else {
      await app.vault.create(this.path, snap.text);
    }
    this.close();
    await app.workspace.openFile(this.path);
    notice('Version restored');
  }
}

export async function openHistory(path: string): Promise<void> {
  const hist = await history.read(path);
  const file = app.vault.getFile(path);
  const current = file ? await app.vault.read(path) : null;
  new HistoryModal(path, hist, current).open();
}

class RecoveryPicker extends SuggestModal<{ path: string; last: number; count: number; matches: number[] }> {
  constructor(private entries: { path: string; last: number; count: number }[]) {
    super('Find a note with saved versions (including deleted notes)…');
    this.setInstructions([['↵', 'open history'], ['esc', 'dismiss']]);
  }
  getItems(q: string) {
    return this.entries
      .map((e) => ({ ...e, r: fuzzy(q, e.path) }))
      .filter((e) => e.r)
      .sort((a, b) => (q ? b.r!.score - a.r!.score : b.last - a.last))
      .map((e) => ({ path: e.path, last: e.last, count: e.count, matches: e.r!.matches }));
  }
  renderItem(item: { path: string; last: number; count: number; matches: number[] }, el: HTMLElement) {
    const gone = !app.vault.getFile(item.path);
    el.append(h('div', { class: 'suggestion-title' }, highlightMatches(item.path.replace(/\.md$/, ''), item.matches), gone ? h('span', { class: 'suggestion-aux' }, '  (deleted)') : null));
    el.append(h('div', { class: 'suggestion-note' }, `${item.count} version${item.count === 1 ? '' : 's'} · last ${relativeTime(item.last)}`));
  }
  choose(item: { path: string }) {
    void openHistory(item.path);
  }
}

export function registerHistory(): void {
  app.vault.on('before-change', (path: string, previous: string) => history.maybeSnapshot(path, previous));
  app.vault.on('rename', (file: TFile, oldPath: string) => {
    if (file?.ext === 'md') history.rename(oldPath, file.path);
  });
  app.commands.add({
    id: 'file-history',
    name: 'Open version history for current file',
    check: () => app.workspace.getActiveFile()?.ext === 'md',
    run: () => void openHistory(app.workspace.getActiveFile()!.path),
  });
  app.commands.add({
    id: 'file-recovery',
    name: 'File recovery: browse saved versions',
    run: async () => {
      const list = await history.list();
      if (!list.length) notice('No saved versions yet.');
      else new RecoveryPicker(list).open();
    },
  });
  app.on('file-menu', (entries: unknown[], view: { file: TFile | null }) => {
    if (view.file?.ext === 'md') entries.push({ title: 'Version history', icon: 'Clock', onClick: () => void openHistory(view.file!.path) });
  });
}
