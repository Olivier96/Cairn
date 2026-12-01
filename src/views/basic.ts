import { app } from '../app';
import { AUDIO_EXTS, IMAGE_EXTS, VIDEO_EXTS } from '../core/vault';
import { h, icon, formatHotkey } from '../ui/dom';
import { View, ViewState } from '../ui/workspace';

export class EmptyView extends View {
  readonly type = 'empty';
  getTitle(): string {
    return 'New tab';
  }
  getIcon(): string {
    return 'File';
  }
  async setState(): Promise<void> {
    const action = (label: string, hotkey: string, run: () => void) =>
      h('button', { class: 'empty-action', onclick: run }, label, hotkey ? h('kbd', null, formatHotkey(hotkey)) : null);
    const recent = app.workspace.recent.filter((p) => app.vault.getFile(p)).slice(0, 6);
    this.el.replaceChildren(
      h('div', { class: 'empty-state' },
        h('div', { class: 'empty-state-title' }, 'No file is open'),
        h('div', { class: 'empty-actions' },
          action('Create new note', 'Mod+N', () => void app.notes.createNote(undefined, 'Untitled', '', { newTab: false })),
          action('Go to file', 'Mod+O', () => app.commands.run('switcher')),
          action("Open today's daily note", '', () => app.commands.run('daily-note')),
          action('Close', '', () => this.leaf.close())),
        recent.length
          ? h('div', { class: 'empty-recent' }, h('div', { class: 'empty-recent-title' }, 'Recent files'),
              ...recent.map((p) => h('button', { class: 'empty-recent-item', onclick: () => void app.workspace.openFile(p) }, icon('FileText', 14), app.vault.getFile(p)!.basename)))
          : null),
    );
  }
}

/** Images, PDFs, audio, video, and anything else that isn't text. */
export class FileView extends View {
  readonly type = 'file';
  getTitle(): string {
    return this.file?.name ?? 'File';
  }
  getIcon(): string {
    const ext = this.file?.ext ?? '';
    return IMAGE_EXTS.has(ext) ? 'Image' : ext === 'pdf' ? 'FileText' : AUDIO_EXTS.has(ext) ? 'FileAudio' : VIDEO_EXTS.has(ext) ? 'FileVideo' : 'File';
  }
  canShow(state: ViewState): boolean {
    return false && !!state;
  }
  async setState(state: ViewState): Promise<void> {
    const file = state.file ? app.vault.getFile(state.file) : null;
    if (!file) return;
    this.file = file;
    const body = h('div', { class: 'file-view' });
    this.el.replaceChildren(h('div', { class: 'view-header' }, h('div', { class: 'view-header-title' }, file.path)), body);
    const url = await app.vault.resourceUrl(file.path);
    if (!url) return;
    if (IMAGE_EXTS.has(file.ext)) body.appendChild(h('img', { src: url, alt: file.name, class: 'image-view' }));
    else if (file.ext === 'pdf') {
      const frame = document.createElement('iframe');
      frame.src = url;
      frame.className = 'pdf-view';
      body.appendChild(frame);
    } else if (VIDEO_EXTS.has(file.ext)) body.appendChild(h('video', { src: url, controls: true }));
    else if (AUDIO_EXTS.has(file.ext)) body.appendChild(h('audio', { src: url, controls: true }));
    else body.appendChild(h('div', { class: 'pane-empty' }, `Cairn can't display .${file.ext} files.`));
  }
}
