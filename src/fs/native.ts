import { FileEntry, FsAdapter } from './types';

/** API exposed by electron/preload.cjs. */
export interface NativeApi {
  pickVault(): Promise<string | null>;
  recentVaults(): Promise<string[]>;
  openVault(path: string): Promise<string | null>;
  list(): Promise<FileEntry[]>;
  read(path: string): Promise<string>;
  readBinary(path: string): Promise<Uint8Array>;
  write(path: string, data: string | Uint8Array): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  remove(path: string): Promise<void>;
  exists(path: string): Promise<boolean>;
  listFolder(path: string): Promise<string[]>;
  onChange(cb: () => void): void;
  openExternal(url: string): Promise<void>;
  onBeforeClose?(cb: () => Promise<void>): void;
  exportPdf?(opts: { name: string; pageSize: string; landscape: boolean }): Promise<string | null>;
  /** Ask where to save a file (a native dialog) and write it there. Resolves to the path, or null if cancelled. */
  saveAs?(opts: { name: string; ext: 'png' | 'svg' | 'pdf'; title?: string }, data: Uint8Array): Promise<string | null>;
  /** Match the window's own background to the page's, so repaints don't flash another colour. */
  setBackground?(color: string): void;
  /** Hardware acceleration: wanted (applies at the next start), on now, whether the graphics card really draws, and how often its process crashed. */
  graphics?(): Promise<{ wanted: boolean; active: boolean; card: boolean; crashes: number }>;
  setGraphics?(on: boolean): Promise<void>;
  /** Restart the app; unsaved edits are flushed first. */
  relaunch?(): void;
  onGraphicsCrash?(cb: (count: number) => void): void;
  networkStatus?(): Promise<{ blocked: { url: string; time: number }[]; layers: string[] }>;
  platform: string;
}

declare global {
  interface Window {
    cairnNative?: NativeApi;
  }
}

export function native(): NativeApi | undefined {
  return window.cairnNative;
}

export class NativeAdapter implements FsAdapter {
  readonly kind = 'desktop' as const;
  constructor(private api: NativeApi, readonly name: string) {}
  list() { return this.api.list(); }
  read(p: string) { return this.api.read(p); }
  readBinary(p: string) { return this.api.readBinary(p); }
  write(p: string, d: string | Uint8Array) { return this.api.write(p, d); }
  mkdir(p: string) { return this.api.mkdir(p); }
  rename(a: string, b: string) { return this.api.rename(a, b); }
  remove(p: string) { return this.api.remove(p); }
  exists(p: string) { return this.api.exists(p); }
  listFolder(p: string) { return this.api.listFolder(p); }
  onExternalChange(cb: () => void) { this.api.onChange(cb); }
}
