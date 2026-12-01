import { FileEntry, FsAdapter, dirname, joinPath, trashName } from './types';

/** Keeps a vault in memory. Used for the demo when the browser has no private storage. */
export class MemoryAdapter implements FsAdapter {
  readonly kind = 'demo' as const;
  private files = new Map<string, { data: Uint8Array; mtime: number }>();
  private folders = new Set<string>();
  private enc = new TextEncoder();
  private dec = new TextDecoder();

  constructor(readonly name: string, initial: Record<string, string> = {}) {
    for (const [p, c] of Object.entries(initial)) this.put(p, this.enc.encode(c));
  }

  private put(path: string, data: Uint8Array): void {
    this.files.set(path, { data, mtime: Date.now() });
    let d = dirname(path);
    while (d) {
      this.folders.add(d);
      d = dirname(d);
    }
  }

  private hidden(p: string): boolean {
    return p.split('/').some((s) => s.startsWith('.'));
  }

  async list(): Promise<FileEntry[]> {
    const out: FileEntry[] = [];
    for (const f of this.folders) if (!this.hidden(f)) out.push({ path: f, kind: 'folder', mtime: 0, size: 0 });
    for (const [p, v] of this.files) if (!this.hidden(p)) out.push({ path: p, kind: 'file', mtime: v.mtime, size: v.data.length });
    return out;
  }

  async read(path: string): Promise<string> {
    const f = this.files.get(path);
    if (!f) throw new Error(`Not found: ${path}`);
    return this.dec.decode(f.data);
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const f = this.files.get(path);
    if (!f) throw new Error(`Not found: ${path}`);
    return f.data;
  }

  async write(path: string, data: string | Uint8Array): Promise<void> {
    this.put(path, typeof data === 'string' ? this.enc.encode(data) : data);
  }

  async listFolder(path: string): Promise<string[]> {
    const prefix = path ? `${path}/` : '';
    return [...this.files.keys()].filter((p) => p.startsWith(prefix) && !p.slice(prefix.length).includes('/')).map((p) => p.slice(prefix.length)).sort();
  }

  async mkdir(path: string): Promise<void> {
    let d = path;
    while (d) {
      this.folders.add(d);
      d = dirname(d);
    }
  }

  async exists(path: string): Promise<boolean> {
    return this.files.has(path) || this.folders.has(path);
  }

  async rename(from: string, to: string): Promise<void> {
    if (this.files.has(from)) {
      const f = this.files.get(from)!;
      this.files.delete(from);
      this.put(to, f.data);
      return;
    }
    for (const [p, v] of [...this.files]) {
      if (p.startsWith(`${from}/`)) {
        this.files.delete(p);
        this.put(to + p.slice(from.length), v.data);
      }
    }
    for (const f of [...this.folders]) {
      if (f === from || f.startsWith(`${from}/`)) {
        this.folders.delete(f);
        this.folders.add(to + f.slice(from.length));
      }
    }
  }

  async remove(path: string): Promise<void> {
    if (path.startsWith('.trash/') || path.startsWith('.cairn/')) {
      this.files.delete(path);
      return;
    }
    await this.rename(path, joinPath('.trash', trashName(path)));
  }
}
