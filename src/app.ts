import { Emitter } from './core/events';
import type { Vault } from './core/vault';
import type { Settings } from './core/settings';
import type { Workspace } from './ui/workspace';
import type { CommandRegistry } from './ui/commands';
import type { NoteActions } from './features/notes';
import type { Layout } from './ui/layout';

/**
 * Global app object. Modules reach the vault, settings and workspace through
 * this rather than importing each other directly.
 */
export class App extends Emitter {
  vault!: Vault;
  settings!: Settings;
  workspace!: Workspace;
  commands!: CommandRegistry;
  notes!: NoteActions;
  layout!: Layout;
  root!: HTMLElement;

  /**
   * Web links never open on their own: the desktop shell shows its own
   * confirmation; in the browser we ask here first.
   */
  openExternal(url: string): void {
    const native = window.cairnNative;
    if (native) {
      void native.openExternal(url);
      return;
    }
    void import('./ui/modal').then(async ({ confirm }) => {
      const ok = await confirm('Open web link?', `This opens ${url} in a new browser tab. Cairn itself never connects to the internet.`, 'Open link', false);
      if (ok) window.open(url, '_blank', 'noopener,noreferrer');
    });
  }
}

export const app = new App();
