export interface FileEntry {
  path: string;
  kind: 'file' | 'folder';
  mtime: number;
  size: number;
}

/**
 * Everything the app needs from a storage backend. Paths are vault-relative,
 * forward-slash separated, with no leading slash ("Folder/Note.md").
 */
export interface FsAdapter {
  readonly name: string;
  readonly kind: 'browser' | 'desktop' | 'demo';
  /** Recursive listing; skips dot-folders (.obsidian, .cairn, .trash, .git). */
  list(): Promise<FileEntry[]>;
  read(path: string): Promise<string>;
  readBinary(path: string): Promise<Uint8Array>;
  write(path: string, data: string | Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Moves to the vault's .trash folder rather than deleting outright. */
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  /** Names of the files directly inside a folder (works for hidden folders like .obsidian/snippets). */
  listFolder(path: string): Promise<string[]>;
  /** Called when files change outside the app (desktop only). */
  onExternalChange?(cb: () => void): void;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

export function basename(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? path : path.slice(i + 1);
}

export function joinPath(...parts: string[]): string {
  return parts
    .filter((p) => p !== '' && p !== '/')
    .join('/')
    .replace(/\/+/g, '/')
    .replace(/^\//, '')
    .replace(/\/$/, '');
}

export function extname(path: string): string {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
}

export function stripExt(name: string): string {
  const i = name.lastIndexOf('.');
  return i <= 0 ? name : name.slice(0, i);
}

export function trashName(path: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const b = basename(path);
  const ext = extname(b);
  return ext ? `${stripExt(b)} ${stamp}.${ext}` : `${b} ${stamp}`;
}
