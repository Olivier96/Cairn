import { FileEntry, FsAdapter, basename, dirname, joinPath, trashName } from './types';

/**
 * Storage backed by the browser's File System Access API. Works with a real
 * folder picked via showDirectoryPicker (Chrome / Edge), and with the origin
 * private file system (used for the demo vault).
 */
export class FsaAdapter implements FsAdapter {
  readonly name: string;
  constructor(private root: FileSystemDirectoryHandle, readonly kind: 'browser' | 'demo' = 'browser') {
    this.name = root.name || 'Vault';
  }

  private async dir(path: string, create = false): Promise<FileSystemDirectoryHandle> {
    let h = this.root;
    if (!path) return h;
    for (const part of path.split('/')) {
      if (!part) continue;
      h = await h.getDirectoryHandle(part, { create });
    }
    return h;
  }

  private async file(path: string, create = false): Promise<FileSystemFileHandle> {
    const d = await this.dir(dirname(path), create);
    return d.getFileHandle(basename(path), { create });
  }

  async list(): Promise<FileEntry[]> {
    const out: FileEntry[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string): Promise<void> => {
      const jobs: Promise<void>[] = [];
      for await (const [name, handle] of dir.entries()) {
        if (name.startsWith('.') || name === 'node_modules') continue;
        const p = prefix ? `${prefix}/${name}` : name;
        if (handle.kind === 'directory') {
          out.push({ path: p, kind: 'folder', mtime: 0, size: 0 });
          jobs.push(walk(handle as FileSystemDirectoryHandle, p));
        } else {
          jobs.push(
            (handle as FileSystemFileHandle).getFile().then((f) => {
              out.push({ path: p, kind: 'file', mtime: f.lastModified, size: f.size });
            }),
          );
        }
      }
      await Promise.all(jobs);
    };
    await walk(this.root, '');
    return out;
  }

  async read(path: string): Promise<string> {
    const f = await (await this.file(path)).getFile();
    return f.text();
  }

  async readBinary(path: string): Promise<Uint8Array> {
    const f = await (await this.file(path)).getFile();
    return new Uint8Array(await f.arrayBuffer());
  }

  async write(path: string, data: string | Uint8Array): Promise<void> {
    const fh = await this.file(path, true);
    const w = await fh.createWritable();
    await w.write(data as FileSystemWriteChunkType);
    await w.close();
  }

  async listFolder(path: string): Promise<string[]> {
    try {
      const d = await this.dir(path);
      const out: string[] = [];
      for await (const [name, handle] of d.entries()) if (handle.kind === 'file') out.push(name);
      return out.sort();
    } catch {
      return [];
    }
  }

  async mkdir(path: string): Promise<void> {
    await this.dir(path, true);
  }

  async exists(path: string): Promise<boolean> {
    try {
      await this.file(path);
      return true;
    } catch {
      try {
        await this.dir(path);
        return true;
      } catch {
        return false;
      }
    }
  }

  private async isDir(path: string): Promise<boolean> {
    try {
      await this.dir(path);
      return true;
    } catch {
      return false;
    }
  }

  async rename(from: string, to: string): Promise<void> {
    if (from === to) return;
    if (await this.isDir(from)) {
      await this.copyDir(from, to);
      const parent = await this.dir(dirname(from));
      await parent.removeEntry(basename(from), { recursive: true });
      return;
    }
    const src = await this.file(from);
    const destDir = await this.dir(dirname(to), true);
    const movable = src as unknown as { move?: (d: FileSystemDirectoryHandle, n: string) => Promise<void> };
    if (typeof movable.move === 'function') {
      try {
        await movable.move(destDir, basename(to));
        return;
      } catch {
        /* fall back to copy + delete */
      }
    }
    const data = await this.readBinary(from);
    await this.write(to, data);
    const parent = await this.dir(dirname(from));
    await parent.removeEntry(basename(from));
  }

  private async copyDir(from: string, to: string): Promise<void> {
    const src = await this.dir(from);
    await this.dir(to, true);
    for await (const [name, handle] of src.entries()) {
      if (handle.kind === 'directory') await this.copyDir(`${from}/${name}`, `${to}/${name}`);
      else await this.write(`${to}/${name}`, await this.readBinary(`${from}/${name}`));
    }
  }

  async remove(path: string): Promise<void> {
    // Files in .trash and Cairn's own .cairn data are deleted outright; everything else goes to .trash.
    if (path.startsWith('.trash/') || path.startsWith('.cairn/')) {
      const parent = await this.dir(dirname(path));
      await parent.removeEntry(basename(path), { recursive: true });
      return;
    }
    await this.rename(path, joinPath('.trash', trashName(path)));
  }
}

// ---- Remembering the last vault handle between sessions (IndexedDB) ----

const DB = 'cairn';
const STORE = 'handles';

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveHandle(key: string, handle: FileSystemDirectoryHandle): Promise<void> {
  try {
    const db = await idb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put(handle, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch {
    /* storage unavailable: the user just picks the folder again next time */
  }
}

export async function loadHandle(key: string): Promise<FileSystemDirectoryHandle | null> {
  try {
    const db = await idb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(key);
      req.onsuccess = () => resolve((req.result as FileSystemDirectoryHandle) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (o: { mode: string }) => Promise<PermissionState>;
  requestPermission?: (o: { mode: string }) => Promise<PermissionState>;
};

export async function ensurePermission(handle: FileSystemDirectoryHandle, request: boolean): Promise<boolean> {
  const h = handle as PermissionHandle;
  if (!h.queryPermission) return true;
  if ((await h.queryPermission({ mode: 'readwrite' })) === 'granted') return true;
  if (!request || !h.requestPermission) return false;
  return (await h.requestPermission({ mode: 'readwrite' })) === 'granted';
}

export function supportsFolderAccess(): boolean {
  return typeof (window as unknown as { showDirectoryPicker?: unknown }).showDirectoryPicker === 'function';
}

export async function pickFolder(): Promise<FileSystemDirectoryHandle | null> {
  const picker = (window as unknown as {
    showDirectoryPicker: (o: { mode: string; id?: string }) => Promise<FileSystemDirectoryHandle>;
  }).showDirectoryPicker;
  try {
    return await picker({ mode: 'readwrite', id: 'cairn-vault' });
  } catch {
    return null;
  }
}
