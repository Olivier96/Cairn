import { app } from '../app';
import type { TFile } from '../core/vault';
import { basename, dirname, extname, joinPath, stripExt } from '../fs/types';
import { confirm, notice, prompt, SuggestModal } from '../ui/modal';
import { fuzzy, h, highlightMatches } from '../ui/dom';

/** Everyday file actions shared by the explorer, commands and views. */
export class NoteActions {
  newNoteFolder(sourcePath?: string): string {
    const s = app.settings;
    if (s.newFileLocation === 'current') {
      const src = sourcePath ?? app.workspace.getActiveFile()?.path;
      return src ? dirname(src) : '';
    }
    if (s.newFileLocation === 'folder') return s.newFileFolder.replace(/^\/|\/$/g, '');
    return '';
  }

  async createNote(folder?: string, name = 'Untitled', content = '', opts: { newTab?: boolean } = {}): Promise<TFile | null> {
    const dir = folder ?? this.newNoteFolder();
    if (dir && !app.vault.isFolder(dir)) await app.vault.createFolder(dir);
    const path = app.vault.availablePath(dir, name, 'md');
    try {
      const file = await app.vault.create(path, content);
      const active = app.workspace.activeLeaf;
      const reuse = active && active.view?.type === 'empty';
      await app.workspace.openFile(file.path, { newTab: opts.newTab ?? !reuse, mode: 'live' });
      app.emit('focus-title');
      return file;
    } catch (e) {
      notice(`Couldn't create note: ${e}`);
      return null;
    }
  }

  async createCanvas(folder?: string): Promise<void> {
    const dir = folder ?? this.newNoteFolder();
    const path = app.vault.availablePath(dir, 'Untitled', 'canvas');
    await app.vault.create(path, JSON.stringify({ nodes: [], edges: [] }, null, '\t'));
    await app.workspace.openFile(path, { newTab: true });
  }

  async createFolder(parent = ''): Promise<void> {
    const name = await prompt('New folder', 'Untitled', 'Folder name', 'Create');
    if (!name) return;
    const path = joinPath(parent, name.replace(/[\\:*?"<>|]/g, ''));
    if (app.vault.isFolder(path) || app.vault.getFile(path)) {
      notice('A file or folder with that name already exists');
      return;
    }
    await app.vault.createFolder(path);
  }

  async rename(path: string): Promise<void> {
    const isFolder = app.vault.isFolder(path);
    const file = app.vault.getFile(path);
    const current = isFolder ? basename(path) : file?.ext === 'md' ? stripExt(basename(path)) : basename(path);
    const name = await prompt(isFolder ? 'Rename folder' : 'Rename file', current, '', 'Rename');
    if (!name || name === current) return;
    await this.renameTo(path, name);
  }

  async renameTo(path: string, name: string): Promise<boolean> {
    const isFolder = app.vault.isFolder(path);
    const file = app.vault.getFile(path);
    const clean = name.replace(/[\\/:*?"<>|]/g, '').trim();
    if (!clean) return false;
    const newName = !isFolder && file?.ext === 'md' && !clean.toLowerCase().endsWith('.md') ? `${clean}.md` : clean;
    const newPath = joinPath(dirname(path), newName);
    if (newPath === path) return true;
    try {
      await app.vault.rename(path, newPath);
      return true;
    } catch (e) {
      notice(String(e instanceof Error ? e.message : e));
      return false;
    }
  }

  async move(path: string, targetFolder: string): Promise<void> {
    const newPath = joinPath(targetFolder, basename(path));
    if (newPath === path || targetFolder === path || targetFolder.startsWith(`${path}/`)) return;
    try {
      await app.vault.rename(path, newPath);
    } catch (e) {
      notice(String(e instanceof Error ? e.message : e));
    }
  }

  async promptMove(path: string): Promise<void> {
    new FolderPicker((folder) => void this.move(path, folder)).open();
  }

  async delete(path: string): Promise<void> {
    const isFolder = app.vault.isFolder(path);
    if (app.settings.confirmDelete) {
      const ok = await confirm(isFolder ? 'Delete folder' : 'Delete file', `"${basename(path)}" will be moved to the vault's .trash folder.`);
      if (!ok) return;
    }
    await app.vault.delete(path);
  }

  async duplicate(path: string): Promise<void> {
    const file = app.vault.getFile(path);
    if (!file) return;
    const target = app.vault.availablePath(file.parent, `${file.basename} copy`, file.ext);
    if (file.ext === 'md' || file.ext === 'canvas') await app.vault.create(target, await app.vault.read(path));
    else await app.vault.writeBinary(target, await app.vault.fs.readBinary(path));
    await app.workspace.openFile(target, { newTab: true });
  }

  /** Where a pasted/dropped attachment should be saved, following the vault's setting. */
  attachmentPath(filename: string, sourcePath: string): string {
    const setting = (app.settings.attachmentFolder || '/').trim();
    let folder: string;
    if (setting === '/' || setting === '') folder = '';
    else if (setting === './') folder = dirname(sourcePath);
    else if (setting.startsWith('./')) folder = joinPath(dirname(sourcePath), setting.slice(2));
    else folder = setting.replace(/^\/|\/$/g, '');
    const ext = extname(filename);
    return app.vault.availablePath(folder, stripExt(filename), ext || 'bin');
  }

  async saveAttachment(data: Uint8Array, filename: string, sourcePath: string): Promise<TFile> {
    const path = this.attachmentPath(filename, sourcePath);
    if (dirname(path) && !app.vault.isFolder(dirname(path))) await app.vault.createFolder(dirname(path));
    return app.vault.writeBinary(path, data);
  }

  linkTo(file: TFile, sourcePath: string, embed = false): string {
    if (app.settings.useMarkdownLinks) {
      const url = encodeURI(file.path).replace(/\(/g, '%28').replace(/\)/g, '%29');
      return `${embed ? '!' : ''}[${file.ext === 'md' ? file.basename : ''}](${url})`;
    }
    void sourcePath;
    return `${embed ? '!' : ''}[[${app.vault.linkText(file)}]]`;
  }
}

class FolderPicker extends SuggestModal<{ path: string; matches: number[] }> {
  constructor(private onPick: (folder: string) => void) {
    super('Move to folder…');
    this.setInstructions([['↵', 'move'], ['esc', 'cancel']]);
  }
  getItems(q: string) {
    const folders = ['', ...[...app.vault.folders].sort()];
    return folders
      .map((p) => ({ p, r: fuzzy(q, p || '/') }))
      .filter((x) => x.r)
      .sort((a, b) => (q ? b.r!.score - a.r!.score : 0))
      .map((x) => ({ path: x.p, matches: x.r!.matches }));
  }
  renderItem(item: { path: string; matches: number[] }, el: HTMLElement) {
    el.append(h('span', { class: 'suggestion-title' }, item.path ? highlightMatches(item.path, item.matches) : '/ (vault root)'));
  }
  choose(item: { path: string }) {
    this.onPick(item.path);
  }
}
