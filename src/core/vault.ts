import { Emitter } from './events';
import { FileMeta, LinkRef, parseMarkdown } from './parse';
import { FsAdapter, basename, dirname, extname, joinPath, stripExt } from '../fs/types';

export interface TFile {
  path: string;
  name: string;
  basename: string;
  ext: string;
  parent: string;
  mtime: number;
  size: number;
}

export const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'avif', 'ico']);
export const AUDIO_EXTS = new Set(['mp3', 'wav', 'm4a', 'ogg', 'flac', '3gp', 'webm']);
export const VIDEO_EXTS = new Set(['mp4', 'webm', 'ogv', 'mov', 'mkv']);

function makeFile(path: string, mtime = Date.now(), size = 0): TFile {
  const name = basename(path);
  const ext = extname(name);
  return { path, name, basename: ext ? stripExt(name) : name, ext, parent: dirname(path), mtime, size };
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', svg: 'image/svg+xml',
  webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', pdf: 'application/pdf',
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', ogg: 'audio/ogg', flac: 'audio/flac',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', mov: 'video/quicktime',
};

const encoder = new TextEncoder();
/** The size a text takes on disk (UTF-8), to match what a rescan reports. */
function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/**
 * In-memory index of the vault: every file, the text and parsed metadata of
 * every markdown note, and the resolved link graph.
 */
export class Vault extends Emitter {
  files = new Map<string, TFile>();
  folders = new Set<string>();
  content = new Map<string, string>();
  meta = new Map<string, FileMeta>();
  /** source path -> (target path -> count) */
  resolved = new Map<string, Map<string, number>>();
  /** source path -> (unresolved link text -> count) */
  unresolved = new Map<string, Map<string, number>>();
  private byName = new Map<string, TFile[]>();
  private blobUrls = new Map<string, { url: string; mtime: number }>();
  /** Files being written right now: a rescan mid-write would mistake our own save for someone else's. */
  private writing = new Map<string, number>();
  /** What we last wrote to files other than notes, to recognise our own save when a rescan finds it. */
  private ownWrites = new Map<string, string | Uint8Array>();

  constructor(public fs: FsAdapter) {
    super();
  }

  get name(): string {
    return this.fs.name;
  }

  // ---------------------------------------------------------------- loading

  async load(onProgress?: (done: number, total: number) => void): Promise<void> {
    const entries = await this.fs.list();
    this.files.clear();
    this.folders.clear();
    for (const e of entries) {
      if (e.kind === 'folder') this.folders.add(e.path);
      else this.files.set(e.path, makeFile(e.path, e.mtime, e.size));
    }
    const md = [...this.files.values()].filter((f) => f.ext === 'md');
    let done = 0;
    await pool(md, 24, async (f) => {
      try {
        const text = await this.fs.read(f.path);
        this.content.set(f.path, text);
        this.meta.set(f.path, parseMarkdown(text));
      } catch (e) {
        console.warn('[cairn] could not read', f.path, e);
      }
      done++;
      if (onProgress && done % 50 === 0) onProgress(done, md.length);
    });
    this.rebuildNames();
    this.resolveAll();
    this.emit('loaded');
  }

  /** Re-scan the disk for changes made outside the app. */
  async refresh(): Promise<boolean> {
    let entries;
    try {
      entries = await this.fs.list();
    } catch {
      return false;
    }
    let changed = false;
    const seen = new Set<string>();
    const seenFolders = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'folder') {
        seenFolders.add(e.path);
        if (!this.folders.has(e.path)) {
          this.folders.add(e.path);
          changed = true;
        }
        continue;
      }
      seen.add(e.path);
      if (this.writing.has(e.path)) continue;
      const existing = this.files.get(e.path);
      if (!existing) {
        const f = makeFile(e.path, e.mtime, e.size);
        this.files.set(e.path, f);
        if (f.ext === 'md') await this.reindex(f.path, await this.fs.read(f.path));
        changed = true;
        this.emit('create', f);
      } else if (existing.mtime !== e.mtime || existing.size !== e.size) {
        existing.mtime = e.mtime;
        existing.size = e.size;
        if (existing.ext === 'md') {
          const text = await this.fs.read(e.path);
          const before = this.content.get(e.path);
          if (text !== before) {
            if (before != null) this.emit('before-change', e.path, before);
            await this.reindex(e.path, text);
            changed = true;
            this.emit('modify', existing, 'external');
          }
        } else if (await this.isOwnWrite(e.path)) {
          // Only the timestamp differs from what we know: it's the save we just made.
        } else {
          this.dropBlob(e.path);
          changed = true;
          this.emit('modify', existing, 'external');
        }
      }
    }
    for (const path of [...this.files.keys()]) {
      if (!seen.has(path)) {
        const f = this.files.get(path)!;
        this.forget(path);
        changed = true;
        this.emit('delete', f);
      }
    }
    for (const folder of [...this.folders]) {
      if (!seenFolders.has(folder)) {
        this.folders.delete(folder);
        changed = true;
      }
    }
    if (changed) {
      this.rebuildNames();
      this.resolveAll();
      this.emit('changed');
    }
    return changed;
  }

  private async reindex(path: string, text: string): Promise<void> {
    this.content.set(path, text);
    this.meta.set(path, parseMarkdown(text));
  }

  private forget(path: string): void {
    this.files.delete(path);
    this.content.delete(path);
    this.meta.delete(path);
    this.resolved.delete(path);
    this.unresolved.delete(path);
    this.dropBlob(path);
  }

  // ---------------------------------------------------------------- queries

  getFile(path: string): TFile | undefined {
    return this.files.get(path);
  }

  markdownFiles(): TFile[] {
    return [...this.files.values()].filter((f) => f.ext === 'md');
  }

  allFiles(): TFile[] {
    return [...this.files.values()];
  }

  isFolder(path: string): boolean {
    return this.folders.has(path);
  }

  async read(path: string): Promise<string> {
    const cached = this.content.get(path);
    if (cached != null) return cached;
    return this.fs.read(path);
  }

  private rebuildNames(): void {
    this.byName.clear();
    const add = (key: string, f: TFile) => {
      const k = key.toLowerCase();
      const list = this.byName.get(k);
      if (list) list.push(f);
      else this.byName.set(k, [f]);
    };
    for (const f of this.files.values()) {
      add(f.name, f);
      if (f.ext === 'md') add(f.basename, f);
    }
  }

  /** Resolve a link path ("Note", "Folder/Note", "image.png") from a source note. */
  resolveLink(linkpath: string, sourcePath = ''): TFile | null {
    let lp = linkpath.trim().replace(/\\/g, '/');
    if (!lp) return sourcePath ? this.files.get(sourcePath) ?? null : null;
    if (lp.startsWith('/')) lp = lp.slice(1);
    // Relative paths like ./x or ../x
    if (lp.startsWith('./') || lp.startsWith('../')) {
      const parts = dirname(sourcePath).split('/').filter(Boolean);
      for (const seg of lp.split('/')) {
        if (seg === '..') parts.pop();
        else if (seg !== '.') parts.push(seg);
      }
      lp = parts.join('/');
    }
    const exact = this.files.get(lp) ?? this.files.get(`${lp}.md`);
    if (exact) return exact;
    const lower = lp.toLowerCase();
    const relative = joinPath(dirname(sourcePath), lp).toLowerCase();
    const name = basename(lower);
    const candidates = this.byName.get(name) ?? [];
    if (!candidates.length) return null;
    const matches = lower.includes('/')
      ? candidates.filter((f) => {
          const p = f.path.toLowerCase();
          const pNoExt = f.ext === 'md' ? p.slice(0, -3) : p;
          return p === relative || pNoExt === relative || p.endsWith(`/${lower}`) || pNoExt.endsWith(`/${lower}`) || p === lower || pNoExt === lower;
        })
      : candidates;
    if (!matches.length) return null;
    if (matches.length === 1) return matches[0];
    const srcDir = dirname(sourcePath);
    const sameDir = matches.find((f) => f.parent === srcDir);
    if (sameDir) return sameDir;
    // Prefer markdown, then the shortest path.
    return [...matches].sort((a, b) => Number(b.ext === 'md') - Number(a.ext === 'md') || a.path.length - b.path.length)[0];
  }

  private resolveFile(path: string): void {
    const meta = this.meta.get(path);
    const res = new Map<string, number>();
    const unres = new Map<string, number>();
    if (meta) {
      for (const l of meta.links) {
        if (!l.link) continue;
        const target = this.resolveLink(l.link, path);
        if (target) res.set(target.path, (res.get(target.path) ?? 0) + 1);
        else unres.set(l.link, (unres.get(l.link) ?? 0) + 1);
      }
    }
    this.resolved.set(path, res);
    this.unresolved.set(path, unres);
  }

  resolveAll(): void {
    this.resolved.clear();
    this.unresolved.clear();
    for (const path of this.meta.keys()) this.resolveFile(path);
  }

  /** Notes that link to `path`, with the matching link references. */
  backlinks(path: string): { source: string; refs: LinkRef[] }[] {
    const out: { source: string; refs: LinkRef[] }[] = [];
    for (const [src, targets] of this.resolved) {
      if (!targets.has(path)) continue;
      const meta = this.meta.get(src);
      const refs = (meta?.links ?? []).filter((l) => l.link && this.resolveLink(l.link, src)?.path === path);
      out.push({ source: src, refs });
    }
    return out.sort((a, b) => a.source.localeCompare(b.source));
  }

  /** Plain-text mentions of a note's name that aren't links yet. */
  unlinkedMentions(path: string): { source: string; lines: { line: number; text: string }[] }[] {
    const file = this.files.get(path);
    if (!file) return [];
    const names = [file.basename, ...(this.meta.get(path)?.aliases ?? [])].filter((n) => n.length > 1);
    const res = names.map((n) => new RegExp(`(^|[^\\p{L}\\p{N}\\[])${escapeRe(n)}($|[^\\p{L}\\p{N}\\]])`, 'iu'));
    const out: { source: string; lines: { line: number; text: string }[] }[] = [];
    for (const [src, text] of this.content) {
      if (src === path) continue;
      const lines = text.split('\n');
      const hits: { line: number; text: string }[] = [];
      lines.forEach((l, i) => {
        if (res.some((r) => r.test(l))) {
          const stripped = l.replace(/\[\[[^\]]*\]\]/g, '');
          if (res.some((r) => r.test(stripped))) hits.push({ line: i, text: l });
        }
      });
      if (hits.length) out.push({ source: src, lines: hits.slice(0, 5) });
    }
    return out;
  }

  tags(): Map<string, { tag: string; count: number }> {
    const out = new Map<string, { tag: string; count: number }>();
    for (const meta of this.meta.values()) {
      for (const t of meta.tags) {
        const k = t.toLowerCase();
        const e = out.get(k);
        if (e) e.count++;
        else out.set(k, { tag: t, count: 1 });
      }
    }
    return out;
  }

  /** The shortest link text that unambiguously points at `file`. */
  linkText(file: TFile): string {
    const key = (file.ext === 'md' ? file.basename : file.name).toLowerCase();
    const same = this.byName.get(key) ?? [];
    const unique = same.filter((f) => f.path !== file.path && (f.ext === 'md') === (file.ext === 'md')).length === 0;
    if (unique) return file.ext === 'md' ? file.basename : file.name;
    return file.ext === 'md' ? file.path.slice(0, -3) : file.path;
  }

  availablePath(folder: string, base: string, ext: string): string {
    const clean = base.replace(/[\\/:*?"<>|#^[\]]/g, '').trim() || 'Untitled';
    let candidate = joinPath(folder, `${clean}.${ext}`);
    for (let i = 1; this.files.has(candidate) || this.folders.has(candidate); i++) {
      candidate = joinPath(folder, `${clean} ${i}.${ext}`);
    }
    return candidate;
  }

  async resourceUrl(path: string): Promise<string | null> {
    const f = this.files.get(path);
    if (!f) return null;
    const cached = this.blobUrls.get(path);
    if (cached && cached.mtime === f.mtime) return cached.url;
    if (cached) URL.revokeObjectURL(cached.url);
    const bytes = await this.fs.readBinary(path);
    const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[f.ext] ?? 'application/octet-stream' }));
    this.blobUrls.set(path, { url, mtime: f.mtime });
    return url;
  }

  private dropBlob(path: string): void {
    const c = this.blobUrls.get(path);
    if (c) URL.revokeObjectURL(c.url);
    this.blobUrls.delete(path);
  }

  // ---------------------------------------------------------------- writes

  async write(path: string, text: string, origin?: unknown): Promise<void> {
    const prev = this.content.get(path);
    if (prev === text && this.files.has(path)) return;
    // Lets file recovery keep the version that's about to be replaced.
    if (prev != null) this.emit('before-change', path, prev, origin);
    await this.track(path, text, () => this.fs.write(path, text));
    let file = this.files.get(path);
    const isNew = !file;
    if (!file) {
      file = makeFile(path);
      this.files.set(path, file);
      this.ensureFolders(file.parent);
    }
    file.mtime = Date.now();
    file.size = byteLength(text);
    if (file.ext === 'md') {
      await this.reindex(path, text);
      if (isNew) {
        this.rebuildNames();
        this.resolveAll();
      } else {
        this.resolveFile(path);
      }
    }
    this.emit(isNew ? 'create' : 'modify', file, origin);
    this.emit('changed');
  }

  async writeBinary(path: string, data: Uint8Array): Promise<TFile> {
    await this.track(path, data, () => this.fs.write(path, data));
    const file = makeFile(path, Date.now(), data.length);
    this.files.set(path, file);
    this.ensureFolders(file.parent);
    this.dropBlob(path);
    this.rebuildNames();
    this.resolveAll();
    this.emit('create', file);
    this.emit('changed');
    return file;
  }

  /** Run a write, noting that it's ours: rescans leave the file alone meanwhile and recognise it afterwards. */
  private async track(path: string, data: string | Uint8Array, write: () => Promise<void>): Promise<void> {
    this.writing.set(path, (this.writing.get(path) ?? 0) + 1);
    try {
      await write();
      // Notes are compared by their text anyway; other files are remembered until the next rescan sees them.
      if (!path.endsWith('.md')) this.ownWrites.set(path, data);
    } finally {
      const n = (this.writing.get(path) ?? 1) - 1;
      if (n > 0) this.writing.set(path, n);
      else this.writing.delete(path);
    }
  }

  /** Is what's on disk exactly what we last wrote there? */
  private async isOwnWrite(path: string): Promise<boolean> {
    const mine = this.ownWrites.get(path);
    if (mine == null) return false;
    this.ownWrites.delete(path);
    try {
      if (typeof mine === 'string') return (await this.fs.read(path)) === mine;
      const disk = await this.fs.readBinary(path);
      return disk.length === mine.length && disk.every((b, i) => b === mine[i]);
    } catch {
      return false;
    }
  }

  async create(path: string, text = ''): Promise<TFile> {
    if (this.files.has(path)) throw new Error(`"${path}" already exists`);
    await this.write(path, text);
    return this.files.get(path)!;
  }

  private ensureFolders(folder: string): void {
    let f = folder;
    while (f) {
      this.folders.add(f);
      f = dirname(f);
    }
  }

  async createFolder(path: string): Promise<void> {
    await this.fs.mkdir(path);
    this.ensureFolders(path);
    this.emit('changed');
  }

  /**
   * Rename or move a file or folder, rewriting links in other notes so they
   * still point at the right place.
   */
  async rename(oldPath: string, newPath: string): Promise<void> {
    if (oldPath === newPath) return;
    if (this.files.has(newPath) || this.folders.has(newPath)) throw new Error(`"${newPath}" already exists`);
    const isFolder = this.folders.has(oldPath);
    const moved: [string, string][] = isFolder
      ? [...this.files.keys()].filter((p) => p.startsWith(`${oldPath}/`)).map((p) => [p, newPath + p.slice(oldPath.length)])
      : [[oldPath, newPath]];
    const movedMap = new Map(moved);

    // Collect links pointing at moved files before anything changes.
    const edits = new Map<string, { ref: LinkRef; target: string }[]>();
    for (const [src, meta] of this.meta) {
      for (const ref of meta.links) {
        if (!ref.link) continue;
        const t = this.resolveLink(ref.link, src);
        if (t && movedMap.has(t.path)) {
          const list = edits.get(src) ?? [];
          list.push({ ref, target: movedMap.get(t.path)! });
          edits.set(src, list);
        }
      }
    }

    await this.fs.rename(oldPath, newPath);

    for (const [from, to] of moved) {
      const f = this.files.get(from);
      if (!f) continue;
      this.files.delete(from);
      this.files.set(to, { ...makeFile(to, f.mtime, f.size) });
      for (const map of [this.content, this.meta] as Map<string, unknown>[]) {
        if (map.has(from)) {
          map.set(to, map.get(from));
          map.delete(from);
        }
      }
      this.dropBlob(from);
    }
    if (isFolder) {
      for (const folder of [...this.folders]) {
        if (folder === oldPath || folder.startsWith(`${oldPath}/`)) {
          this.folders.delete(folder);
          this.folders.add(newPath + folder.slice(oldPath.length));
        }
      }
    }
    this.ensureFolders(dirname(newPath));
    this.rebuildNames();

    // Rewrite links in affected notes.
    for (const [src0, list] of edits) {
      const src = movedMap.get(src0) ?? src0;
      let text = this.content.get(src);
      if (text == null) continue;
      this.emit('before-change', src, text);
      list.sort((a, b) => b.ref.from - a.ref.from);
      for (const { ref, target } of list) {
        const file = this.files.get(target);
        if (!file) continue;
        text = text.slice(0, ref.from) + this.formatLink(file, ref) + text.slice(ref.to);
      }
      await this.fs.write(src, text);
      await this.reindex(src, text);
      const f = this.files.get(src);
      if (f) f.mtime = Date.now();
    }

    // Canvas cards point at files by path; keep those in step too.
    const canvasEdits: TFile[] = [];
    for (const f of [...this.files.values()]) {
      if (f.ext !== 'canvas') continue;
      try {
        const raw = await this.fs.read(f.path);
        const data = JSON.parse(raw);
        let changed = false;
        for (const node of Array.isArray(data?.nodes) ? data.nodes : []) {
          if (node && typeof node.file === 'string' && movedMap.has(node.file)) {
            node.file = movedMap.get(node.file);
            changed = true;
          }
        }
        if (changed) {
          await this.fs.write(f.path, JSON.stringify(data, null, '\t'));
          f.mtime = Date.now();
          canvasEdits.push(f);
        }
      } catch {
        /* not valid JSON: leave it alone */
      }
    }

    this.resolveAll();
    for (const f of canvasEdits) this.emit('modify', f, 'rename');
    for (const [from, to] of moved) this.emit('rename', this.files.get(to), from);
    if (isFolder) this.emit('rename-folder', newPath, oldPath);
    for (const src of edits.keys()) {
      const f = this.files.get(movedMap.get(src) ?? src);
      if (f) this.emit('modify', f, 'rename');
    }
    this.emit('changed');
  }

  private formatLink(file: TFile, ref: LinkRef): string {
    if (ref.markdown) {
      const url = encodeURI(file.path).replace(/\(/g, '%28').replace(/\)/g, '%29');
      return `${ref.embed ? '!' : ''}[${ref.display ?? ''}](${url}${ref.subpath})`;
    }
    const text = this.linkText(file);
    const keepExt = ref.link.toLowerCase().endsWith('.md') && file.ext === 'md';
    return `${ref.embed ? '!' : ''}[[${keepExt ? `${text}.md` : text}${ref.subpath}${ref.display != null ? `|${ref.display}` : ''}]]`;
  }

  async delete(path: string): Promise<void> {
    const isFolder = this.folders.has(path);
    await this.fs.remove(path);
    const gone = isFolder ? [...this.files.keys()].filter((p) => p.startsWith(`${path}/`)) : [path];
    for (const p of gone) {
      const f = this.files.get(p);
      this.forget(p);
      if (f) this.emit('delete', f);
    }
    if (isFolder) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(`${path}/`)) this.folders.delete(folder);
    }
    this.rebuildNames();
    this.resolveAll();
    this.emit('changed');
  }

  async readJson<T>(path: string): Promise<T | null> {
    try {
      return JSON.parse(await this.fs.read(path)) as T;
    } catch {
      return null;
    }
  }

  async writeJson(path: string, data: unknown): Promise<void> {
    try {
      await this.fs.write(path, JSON.stringify(data, null, 2));
    } catch (e) {
      console.warn('[cairn] could not save', path, e);
    }
  }
}

export function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function pool<T>(items: T[], size: number, fn: (item: T) => Promise<void>): Promise<void> {
  let i = 0;
  const workers = Array.from({ length: Math.min(size, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  });
  await Promise.all(workers);
}
